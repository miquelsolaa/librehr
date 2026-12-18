import { Hono, type MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import {
  createProblemDetails,
  KioskClockRequestSchema,
} from "@librehr/contracts";
import {
  CLOCK_STATUS_AFTER,
  hashKioskPin,
  verifyKioskPin,
} from "@librehr/core";
import {
  TimeRepository,
  EmployeeRepository,
  AuditRepository,
} from "@librehr/db";
import { requireAuth } from "../middleware/auth.js";
import { createRateLimiter } from "../middleware/rate-limit.js";
import { permissionScope } from "../policies/can.js";
import { ForbiddenError } from "../errors/index.js";
import { parseJsonBody } from "../lib/validate.js";
import { FailureLockout } from "../lib/failure-lockout.js";
import { clientIp, rateLimitAddress } from "../lib/client-ip.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import type { TimeChainSigner } from "@librehr/db";
import type { TimeTrackingConfig } from "../lib/time-tracking-config.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { queueTimeClocked } from "../lib/webhook-outbox.js";
import { assertClockTransition } from "../lib/clock-state.js";
function genericInvalid() {
  return createProblemDetails({
    status: 401,
    title: "Unauthorized",
    detail: "Invalid identifier or PIN",
    code: "INVALID_CREDENTIALS",
  });
}

/**
 * TIM-010: shared-device kiosk clocking by identifier + PIN.
 *
 * The device session must hold `time.kiosk`. Attempts are rate limited per IP
 * and failed PINs lock out both the employee (or the unknown identifier)
 * and the IP. Responses do not
 * reveal whether an identifier exists, and the employee's display name is
 * only returned after a successful PIN check.
 */
export function createTimeKioskRoutes(
  sql: Sql,
  options: {
    sign: TimeChainSigner;
    config: TimeTrackingConfig;
    /** Shared store of the rate limit and the PIN lockout (issue #35). */
    rateLimitStore: RateLimitStore;
    /** TRUST_PROXY: reverse-proxy hops whose X-Forwarded-For entries are trusted. */
    trustProxy?: number | undefined;
  },
) {
  const trustProxy = options.trustProxy ?? 0;
  const router = new Hono();
  const timeRepo = new TimeRepository();
  const employeeRepo = new EmployeeRepository();
  const auditRepo = new AuditRepository();
  const { kiosk } = options.config;
  const lockout = new FailureLockout({
    name: "kiosk.pin",
    store: options.rateLimitStore,
    failureWindowMs: kiosk.failureWindowMs,
    lockoutMs: kiosk.lockoutMs,
  });
  const ipRateLimit = createRateLimiter({
    ...kiosk.ipRateLimit,
    name: "kiosk.clock.ip",
    store: options.rateLimitStore,
    trustProxy,
  });

  const requireKioskPermission: MiddlewareHandler = async (c, next) => {
    const user = c.get("user");
    const scope = permissionScope(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "time.kiosk",
    );
    if (scope !== "organization") {
      throw new ForbiddenError({
        detail: "This session is not allowed to operate a kiosk",
      });
    }
    await next();
  };

  // Unknown identifiers are checked against a throwaway hash so that the
  // response time does not reveal whether the identifier exists.
  let decoyHash: Promise<string> | null = null;
  const decoy = () => (decoyHash ??= hashKioskPin("decoy-pin"));

  router.post(
    "/time/kiosk/clock",
    requireAuth,
    requireKioskPermission,
    ipRateLimit,
    async (c) => {
      const user = c.get("user");
      const { identifier, pin, eventType } = await parseJsonBody(
        c,
        KioskClockRequestSchema,
      );

      const ipKey = `ip:${user.organizationId}:${rateLimitAddress(clientIp(c, trustProxy))}`;

      // A fresh lock may be one a correct PIN in flight set and is about to
      // lift (release below), so its refusals get a short Retry-After.
      // The wait is in the body too: a cross-origin browser cannot read
      // Retry-After, and the kiosk screen tells the employee how long.
      const locked = (lockedMs: number) => {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil(lockout.retryAfterMs(lockedMs) / 1000),
        );
        return c.json(
          {
            ...createProblemDetails({
              status: 429,
              title: "Too Many Requests",
              detail: "Too many failed attempts. Please wait before retrying.",
              code: "KIOSK_LOCKED",
            }),
            retryAfterSeconds,
          },
          429,
          {
            "Content-Type": "application/problem+json",
            "Retry-After": retryAfterSeconds.toString(),
          },
        );
      };

      // Both limits are reserved atomically before the PIN is checked
      // (issues #35, #178), so whatever the concurrency across replicas, at
      // most maxFailuresPerIdentifier PINs per employee and maxFailuresPerIp
      // PINs per IP are checked per window. The IP goes first so a locked IP
      // cannot use up employees' attempts.
      const ipReservation = await lockout.reserve(
        ipKey,
        kiosk.maxFailuresPerIp,
      );
      if (!ipReservation.allowed) return locked(ipReservation.lockedMs);

      const found = await withUserTenant(sql, user, (tx) =>
        employeeRepo.findByIdentifier(tx, identifier.trim()),
      );
      // The budget belongs to the employee, not to each way of typing them:
      // keyed on the identifier, an employee with an id, a badge and an email
      // had three budgets. An identifier that does not resolve keeps a budget
      // of its own, with the same limit and the same refusal, so a 429 is not
      // an existence oracle for a single identifier. (Sharing the budget does
      // let a device session see that two identifiers lock together; that is
      // inherent to counting per employee.)
      const identifierKey = found
        ? `emp:${user.organizationId}:${found.id}`
        : `id:${user.organizationId}:${identifier.trim().toLowerCase()}`;
      const reservation = await lockout.reserve(
        identifierKey,
        kiosk.maxFailuresPerIdentifier,
      );
      if (!reservation.allowed) {
        // No PIN was checked: give the IP its attempt back, so one locked
        // employee cannot lock the whole kiosk.
        await lockout.release(ipKey, kiosk.maxFailuresPerIp, ipReservation);
        return locked(reservation.lockedMs);
      }

      const check = found?.pinHash
        ? await verifyKioskPin(pin, found.pinHash, found.pinSalt)
        : { valid: false, needsRehash: false };
      if (!found?.pinHash) await verifyKioskPin(pin, await decoy(), null);

      if (!found || !check.valid) {
        // Both reservations already count this failure.
        return c.json(genericInvalid(), 401, {
          "Content-Type": "application/problem+json",
        });
      }
      // A correct PIN: clear the employee's failures, and give back the
      // IP's attempt without clearing the site's other failures, so a shared
      // kiosk's clock-ins never use its failure budget. Done before the clock
      // event, so a later conflict or error does not leave it counted.
      await lockout.reset(identifierKey);
      await lockout.release(ipKey, kiosk.maxFailuresPerIp, ipReservation);

      const upgradedHash = check.needsRehash ? await hashKioskPin(pin) : null;

      const created = await withUserTenant(sql, user, async (tx) => {
        if (upgradedHash) {
          await employeeRepo.upgradeKioskPinHash(tx, found.id, upgradedHash);
        }

        // TIM-010: the tapped action must be valid for the current status
        // (no clock-in while on a break), checked under the chain lock.
        await timeRepo.lockEmployeeChain(tx, user.organizationId, found.id);
        await assertClockTransition(tx, found.id, eventType);

        const event = await timeRepo.appendEvent(tx, options.sign, {
          organizationId: user.organizationId,
          employeeId: found.id,
          eventType,
          source: "kiosk",
          actorId: found.userId ?? user.id,
        });

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "time.kiosk_clock",
          resourceType: "time_event",
          resourceId: event.id,
          metadata: {
            employeeId: found.id,
            eventType,
            source: "kiosk",
            pinUpgraded: Boolean(upgradedHash),
          },
        });
        await queueTimeClocked(tx, event);

        return event;
      });

      return c.json({
        success: true,
        employeeName: found.preferredName || found.firstName,
        eventType,
        occurredAt: created.occurredAt.toISOString(),
        newStatus: CLOCK_STATUS_AFTER[eventType],
      });
    },
  );

  return router;
}
