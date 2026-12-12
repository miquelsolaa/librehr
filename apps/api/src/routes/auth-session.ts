// Session issuing and break-glass auditing shared by the sign-in paths (split from auth.ts).
import { type Context } from "hono";
import type { Sql } from "postgres";
import { AuditRepository, withTenant } from "@librehr/db";
import type { AuthPort, AuthSession } from "../ports/auth.js";
import {
  setSessionCookie,
  type SessionCookieOptions,
} from "../lib/session-cookie.js";
import { UnauthorizedError } from "../errors/index.js";

export function createAuthSessionHelpers(
  sql: Sql,
  authPort: AuthPort,
  auditRepo: AuditRepository,
  cookieOptions: SessionCookieOptions,
) {
  const issueSession = (c: Context, session: AuthSession) => {
    setSessionCookie(c, session.token, session.expiresAt, cookieOptions);
    // The token travels only in the httpOnly cookie, never in the body.
    return c.json({
      user: session.user,
      expiresAt: session.expiresAt.toISOString(),
    });
  };

  // AUTH-004: a password session that opened in an organization requiring
  // SSO is a break-glass sign-in (admin with TOTP). It is audited in that
  // organization; if the entry cannot be written, the session is revoked so
  // no break-glass sign-in goes unrecorded.
  const auditBreakGlass = async (session: AuthSession) => {
    if (!session.breakGlass) return;
    try {
      await withTenant(
        sql,
        {
          organizationId: session.user.organizationId,
          userId: session.user.id,
        },
        (tx) =>
          auditRepo.log(tx, {
            actorId: session.user.id,
            action: "auth.sso.break_glass",
            resourceType: "user",
            resourceId: session.user.id,
            metadata: { authMethod: "password" },
          }),
      );
    } catch (err) {
      await authPort.revokeSession(session.token);
      throw err;
    }
  };

  const noActiveMembership = () =>
    new UnauthorizedError({
      code: "INVALID_CREDENTIALS",
      detail: "Invalid email or password",
    });
  return { issueSession, auditBreakGlass, noActiveMembership };
}

export type AuthSessionHelpers = ReturnType<typeof createAuthSessionHelpers>;
