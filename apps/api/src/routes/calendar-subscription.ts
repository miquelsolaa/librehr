// LEA-009: secret calendar subscription URLs. Calendar apps that subscribe
// to a URL send no session cookie and no Bearer header, so each user may
// create one revocable secret URL (only its hash is stored). The feed shows
// what the absence calendar shows the owner, every absence as "Away".
import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  CalendarFeedFileParamSchema,
  type AuthUser,
  type CalendarSubscription,
  type CreatedCalendarSubscription,
} from "@librehr/contracts";
import {
  AuditRepository,
  CalendarFeedTokenRepository,
  withTenant,
} from "@librehr/db";
import { requireAuth } from "../middleware/auth.js";
import { logger } from "../middleware/logger.js";
import { NotFoundError } from "../errors/index.js";
import { assertReadsAbsenceCalendar } from "../policies/calendar-visibility.js";
import { buildAbsenceFeed, icsResponse } from "../lib/absence-feed.js";
import {
  enrolmentRequired,
  loadTwoFactorState,
} from "../lib/two-factor-enforcement.js";
import { parseParams } from "../lib/validate.js";
import { withUserTenant } from "../lib/with-user-tenant.js";

const SUBSCRIPTION_PATH = "/v1/calendar/subscription";

export function createCalendarSubscriptionRoutes(sql: Sql) {
  const router = new Hono();
  const tokens = new CalendarFeedTokenRepository();
  const audit = new AuditRepository();

  // 1. GET /calendar/subscription - whether the caller has a secret URL
  router.get("/calendar/subscription", requireAuth, async (c) => {
    const user = c.get("user");
    assertReadsAbsenceCalendar(user);
    const row = await withUserTenant(sql, user, (tx) =>
      tokens.findForUser(tx, user.id),
    );
    const body: CalendarSubscription = {
      active: row !== null,
      createdAt: row ? row.createdAt.toISOString() : null,
      lastUsedAt: row?.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    };
    return c.json(body);
  });

  // 2. POST /calendar/subscription - create a secret URL, revoking any
  // previous one. The URL is returned once.
  router.post("/calendar/subscription", requireAuth, async (c) => {
    const user = c.get("user");
    assertReadsAbsenceCalendar(user);
    const issued = await withUserTenant(sql, user, async (tx) => {
      const result = await tokens.issue(tx, user.id);
      await audit.log(tx, {
        actorId: user.id,
        action: "calendar.subscription.create",
        resourceType: "calendar_feed_token",
        resourceId: result.row.id,
        metadata: { replacedPrevious: result.replaced },
      });
      return result;
    });
    const body: CreatedCalendarSubscription = {
      path: `${SUBSCRIPTION_PATH}/${issued.plainToken}.ics`,
      createdAt: issued.row.createdAt.toISOString(),
    };
    return c.json(body, 201);
  });

  // 3. DELETE /calendar/subscription - revoke the secret URL
  router.delete("/calendar/subscription", requireAuth, async (c) => {
    const user = c.get("user");
    const revoked = await withUserTenant(sql, user, async (tx) => {
      const id = await tokens.revoke(tx, user.id);
      if (id) {
        await audit.log(tx, {
          actorId: user.id,
          action: "calendar.subscription.revoke",
          resourceType: "calendar_feed_token",
          resourceId: id,
        });
      }
      return id !== null;
    });
    if (!revoked) {
      throw new NotFoundError({
        code: "SUBSCRIPTION_NOT_FOUND",
        detail: "There is no calendar subscription to revoke",
      });
    }
    return c.json({ success: true });
  });

  // 4. GET /calendar/subscription/:file - the feed itself, no session. An
  // unknown, revoked or malformed token, and an owner who may no longer
  // sign in or read the calendar, all get the same 404.
  router.get("/calendar/subscription/:file", async (c) => {
    const notFound = { code: "FEED_NOT_FOUND", detail: "Feed not found" };
    const { file } = parseParams(c, CalendarFeedFileParamSchema, notFound);
    const owner = await tokens.findOwner(sql, file.slice(0, -".ics".length));
    if (!owner) throw new NotFoundError(notFound);
    const user: AuthUser = {
      id: owner.userId,
      email: owner.email,
      name: owner.userName ?? "",
      role: owner.role,
      organizationId: owner.organizationId,
    };
    // Same permission as the calendar page, judged on the owner's role
    // today; and, like a personal access token, the URL skips the second
    // factor, so it stops working while the organization requires one the
    // owner has not set up.
    try {
      assertReadsAbsenceCalendar(user);
    } catch {
      throw new NotFoundError(notFound);
    }
    if (
      enrolmentRequired({
        role: user.role,
        ...(await loadTwoFactorState(sql, user)),
      })
    ) {
      throw new NotFoundError(notFound);
    }
    const tenant = { organizationId: user.organizationId, userId: user.id };
    const ics = await withTenant(sql, tenant, (tx) =>
      buildAbsenceFeed(c, tx, user, { coarse: true }),
    );
    // Shown to the owner as "last used"; a failed write must not fail the
    // feed. Logged by token id and error class only, never the token.
    void withTenant(sql, tenant, (tx) =>
      tokens.recordUsage(tx, owner.id),
    ).catch((err: unknown) => {
      logger.warn({
        msg: "could not record calendar feed usage",
        feedTokenId: owner.id,
        errName: err instanceof Error ? err.name : "unknown",
      });
    });
    return icsResponse(ics, "librehr-absences.ics");
  });

  return router;
}
