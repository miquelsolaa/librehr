// Terminate and field reveal endpoints, split from employees.ts.
import {
  createProblemDetails,
  TerminateEmployeeRequestSchema,
  RevealFieldRequestSchema,
} from "@librehr/contracts";
import { LastAdminRepository } from "@librehr/db";
import {
  LastAdminError,
  NotFoundError,
  SsoBreakGlassRequiredError,
} from "../errors/index.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { clientIp } from "../lib/client-ip.js";
import { requireAuth } from "../middleware/auth.js";
import { can } from "../policies/can.js";
import { toEmployeeProfile } from "../policies/employee-visibility.js";
import type { Hono } from "hono";
import type { EmployeeRoutesContext } from "./employees-context.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { queueWebhookEvent } from "../lib/webhook-outbox.js";

const lastAdmin = new LastAdminRepository();

export function registerLifecycleRoutes(
  router: Hono,
  ctx: EmployeeRoutesContext,
): void {
  const {
    sql,
    trustProxy,
    employeeRepo,
    auditRepo,
    accessRevocationRepo,
    ssoRepo,
  } = ctx;
  router.post("/employees/:id/terminate", requireAuth, async (c) => {
    const user = c.get("user");
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "employee.write",
      {
        organizationId: user.organizationId,
        employeeId: id,
      },
    );

    if (!allowed) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to terminate this employee",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const input = await parseJsonBody(c, TerminateEmployeeRequestSchema, {
      code: "VALIDATION_FAILED",
    });

    const terminated = await withUserTenant(sql, user, async (tx) => {
      const target = await employeeRepo.findById(tx, id);
      if (!target) {
        throw new NotFoundError({ detail: "Employee not found" });
      }
      // AUTH-004: an organization that requires SSO keeps at least one
      // break-glass admin, whatever the termination date.
      if (
        target.userId &&
        (await ssoRepo.isLastBreakGlassAdmin(tx, target.userId))
      ) {
        throw new SsoBreakGlassRequiredError();
      }
      // Every organization keeps an active admin, whatever the date: a
      // termination cannot be undone and nobody else could invite one.
      if (
        target.userId &&
        (await lastAdmin.isLastActiveAdmin(tx, target.userId))
      ) {
        throw new LastAdminError();
      }
      const result = await employeeRepo.terminate(tx, id, input);
      // EMP-007: when the date is today or past (org time zone) the user's
      // sessions and tokens in this org go now; a future date is enforced
      // by the identity lookups once it arrives.
      const access = await accessRevocationRepo.revokeIfTerminated(tx, id);
      await auditRepo.log(tx, {
        actorId: user.id,
        action: "employee.terminate",
        resourceType: "employee",
        resourceId: id,
        metadata: {
          reason: input.terminationReason,
          date: input.terminationDate,
          accessRevoked: access.revoked,
          sessionsRevoked: access.sessions,
          tokensRevoked: access.tokens,
        },
      });
      await queueWebhookEvent(tx, "employee.terminated", {
        employeeId: id,
        terminationDate: input.terminationDate,
      });
      return result;
    });

    return c.json(toEmployeeProfile(terminated, "full"));
  });

  router.post("/employees/:id/reveal", requireAuth, async (c) => {
    const user = c.get("user");
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "employee.read_sensitive",
      {
        organizationId: user.organizationId,
        employeeId: id,
      },
    );

    if (!allowed) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to reveal sensitive employee data",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const input = await parseJsonBody(c, RevealFieldRequestSchema, {
      code: "VALIDATION_FAILED",
    });

    const field = input.field;

    const value = await withUserTenant(sql, user, async (tx) => {
      if (!(await employeeRepo.findById(tx, id))) {
        throw new NotFoundError({ detail: "Employee not found" });
      }
      const revealed = await employeeRepo.revealSensitiveField(tx, id, field);

      // Immutable audit log recording who revealed the sensitive field
      await auditRepo.log(tx, {
        actorId: user.id,
        action: "employee.reveal_sensitive",
        resourceType: "employee",
        resourceId: id,
        metadata: {
          field,
          // Resolved like rate limiting: a client-supplied
          // X-Forwarded-For is only believed through trusted proxies.
          ip: clientIp(c, trustProxy),
        },
      });

      return revealed;
    });

    return c.json({ field, value });
  });
}
