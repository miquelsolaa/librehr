import { Hono } from "hono";
import type { Sql } from "postgres";
import { type AuthUser, type UserSession } from "@librehr/contracts";
import {
  withTenant,
  SessionRepository,
  AuditRepository,
  UserRepository,
} from "@librehr/db";
import { NotFoundError } from "../errors/index.js";
import type { AuthSession } from "../ports/auth.js";
import { IdParamSchema, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { requireInteractiveSession } from "../middleware/pat-scopes.js";
import { createRateLimiter } from "../middleware/rate-limit.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import {
  clearSessionCookie,
  type SessionCookieOptions,
} from "../lib/session-cookie.js";

export interface SessionRouteOptions extends SessionCookieOptions {
  /** Shared store of the rate limits (AUTH-001). */
  rateLimitStore: RateLimitStore;
}

/**
 * AUTH-002: the signed-in user's own sessions. Session-only: a personal access
 * token gets 403 TOKEN_SCOPE_INSUFFICIENT, so a token cannot end the sessions
 * of its owner or list them. Mounted under /v1/auth.
 */
export function createSessionRoutes(sql: Sql, options: SessionRouteOptions) {
  const router = new Hono();
  const sessionRepo = new SessionRepository();
  const auditRepo = new AuditRepository();
  const userRepo = new UserRepository();

  const limit = createRateLimiter({
    name: "auth.sessions.user",
    store: options.rateLimitStore,
    windowMs: 60_000,
    max: 30,
    trustProxy: options.trustProxy,
    account: (c) => c.get("user").id,
  });

  const tenant = (user: AuthUser) => ({
    organizationId: user.organizationId,
    userId: user.id,
  });

  // 1. GET /sessions - the user's active sessions, newest first.
  router.get("/sessions", requireAuth, limit, async (c) => {
    requireInteractiveSession(c);
    const user = c.get("user");
    const session = c.get("session") as AuthSession | undefined;

    const rows = await withTenant(sql, tenant(user), (tx) =>
      sessionRepo.listForUser(tx, user.id, session?.token),
    );
    const items: UserSession[] = rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent: row.isCurrent,
    }));
    return c.json({ items });
  });

  // 2. DELETE /sessions/:id - end one of the user's sessions. Revoking the
  // current one signs the user out. Another user's session is simply not
  // found and stays valid. A session of another organization that the same
  // user belongs to is theirs and can be ended (D-28): sessions belong to the
  // person, not to an organization.
  router.delete("/sessions/:id", requireAuth, limit, async (c) => {
    requireInteractiveSession(c);
    const user = c.get("user");
    const session = c.get("session") as AuthSession | undefined;
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Session not found",
    });

    const result = await withTenant(sql, tenant(user), async (tx) => {
      const revoked = await sessionRepo.revokeForUser(
        tx,
        user.id,
        id,
        session?.token,
      );
      if (!revoked.revoked) {
        throw new NotFoundError({ detail: "Session not found" });
      }
      // Ids and a flag only: no token, address or user agent (AGENTS.md 4).
      await auditRepo.log(tx, {
        actorId: user.id,
        action: "auth.session.revoke",
        resourceType: "session",
        resourceId: id,
        metadata: { current: revoked.wasCurrent },
      });
      return revoked;
    });

    if (result.wasCurrent) clearSessionCookie(c, options);
    return c.json({ success: true });
  });

  // 3. DELETE /sessions - "sign out everywhere": end every session of the
  // user except the one making the request, in every organization (D-28).
  router.delete("/sessions", requireAuth, limit, async (c) => {
    requireInteractiveSession(c);
    const user = c.get("user");
    const session = c.get("session") as AuthSession | undefined;
    // Without the caller's own token every session would go, this one too.
    if (!session?.token) throw new Error("Interactive session without token");
    const token = session.token;

    const revoked = await withTenant(sql, tenant(user), async (tx) => {
      const count = await userRepo.revokeOtherSessions(tx, user.id, token);
      await auditRepo.log(tx, {
        actorId: user.id,
        action: "auth.session.revoke_others",
        resourceType: "user",
        resourceId: user.id,
        metadata: { sessionsRevoked: count },
      });
      return count;
    });
    return c.json({ revoked });
  });

  return router;
}
