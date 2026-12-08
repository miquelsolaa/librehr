import type { Sql } from "postgres";
import { hashBearerToken } from "../crypto/token-hash.js";
import type { TenantTx } from "../with-tenant.js";

/** One active session of a user, as shown on the security page (AUTH-002). */
export interface UserSessionRow {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  isCurrent: boolean;
}

/**
 * The signed-in user's own sessions (AUTH-002). Sessions have no RLS and the
 * runtime role has no direct privilege on them (0057), so both calls go
 * through the functions of migration 0071, which filter on the user id.
 */
export class SessionRepository {
  /** Active sessions of the user, newest first. `currentToken` marks the caller's. */
  async listForUser(
    db: TenantTx | Sql,
    userId: string,
    currentToken: string | undefined,
  ): Promise<UserSessionRow[]> {
    const currentHash =
      currentToken === undefined ? "" : hashBearerToken(currentToken);
    return db<UserSessionRow[]>`
      SELECT id, created_at AS "createdAt", expires_at AS "expiresAt",
             is_current AS "isCurrent"
      FROM public.librehr_auth_list_user_sessions(${userId}::uuid, ${currentHash}::text)`;
  }

  /**
   * Ends one session of the user. `revoked` is false when no session of this
   * user has the id; `wasCurrent` is true when it was the caller's own.
   */
  async revokeForUser(
    db: TenantTx | Sql,
    userId: string,
    sessionId: string,
    currentToken: string | undefined,
  ): Promise<{ revoked: boolean; wasCurrent: boolean }> {
    const currentHash =
      currentToken === undefined ? "" : hashBearerToken(currentToken);
    const [row] = await db<{ revoked: boolean; wasCurrent: boolean }[]>`
      SELECT revoked, was_current AS "wasCurrent"
      FROM public.librehr_auth_revoke_user_session(
        ${userId}::uuid, ${sessionId}::uuid, ${currentHash}::text)`;
    return {
      revoked: row?.revoked ?? false,
      wasCurrent: row?.wasCurrent ?? false,
    };
  }
}
