// LEA-009: secret calendar subscription URLs (migration 0082).
import crypto from "node:crypto";
import type { Sql } from "postgres";
import { hashBearerToken } from "../crypto/token-hash.js";
import type { TenantTx } from "../with-tenant.js";

/** Prefix of a feed token; distinct from personal access tokens (`lhr_`). */
export const CALENDAR_FEED_TOKEN_PREFIX = "lhrcal_";

/** What the owner sees about their feed token: never the token itself. */
export interface CalendarFeedTokenRow {
  id: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** The owner of a live feed token, as the feed route needs them. */
export interface CalendarFeedTokenOwner {
  id: string;
  organizationId: string;
  userId: string;
  email: string;
  userName: string | null;
  role: string;
}

/** How stale `last_used_at` may be, as for personal access tokens. */
const USAGE_WRITE_INTERVAL_SECONDS = 5 * 60;

export class CalendarFeedTokenRepository {
  async findForUser(
    tx: TenantTx,
    userId: string,
  ): Promise<CalendarFeedTokenRow | null> {
    const rows = await tx<CalendarFeedTokenRow[]>`
      SELECT id, created_at AS "createdAt", last_used_at AS "lastUsedAt"
      FROM calendar_feed_tokens
      WHERE user_id = ${userId}
    `;
    return rows[0] ?? null;
  }

  /**
   * Issues a new token for the user, replacing (and so revoking) any
   * previous one. The plain token is returned once; only its hash is kept.
   */
  async issue(
    tx: TenantTx,
    userId: string,
  ): Promise<{
    row: CalendarFeedTokenRow;
    plainToken: string;
    replaced: boolean;
  }> {
    const plainToken = `${CALENDAR_FEED_TOKEN_PREFIX}${crypto
      .randomBytes(32)
      .toString("base64url")}`;
    const previous = await this.findForUser(tx, userId);
    const rows = await tx<CalendarFeedTokenRow[]>`
      INSERT INTO calendar_feed_tokens (user_id, token_hash)
      VALUES (${userId}, ${hashBearerToken(plainToken)})
      ON CONFLICT (organization_id, user_id) DO UPDATE
        SET token_hash = EXCLUDED.token_hash,
            created_at = now(),
            last_used_at = NULL
      RETURNING id, created_at AS "createdAt", last_used_at AS "lastUsedAt"
    `;
    return { row: rows[0]!, plainToken, replaced: previous !== null };
  }

  /** Revokes the user's token. Returns the revoked row's id, if any. */
  async revoke(tx: TenantTx, userId: string): Promise<string | null> {
    const rows = await tx<{ id: string }[]>`
      DELETE FROM calendar_feed_tokens WHERE user_id = ${userId} RETURNING id
    `;
    return rows[0]?.id ?? null;
  }

  /**
   * The owner of a plain token, before any tenant context exists, through
   * the SECURITY DEFINER lookup of 0082. Null when the token is unknown or
   * its owner may no longer sign in to the organization.
   */
  async findOwner(
    sql: Sql,
    plainToken: string,
  ): Promise<CalendarFeedTokenOwner | null> {
    const rows = await sql<CalendarFeedTokenOwner[]>`
      SELECT id, organization_id AS "organizationId", user_id AS "userId",
             email, user_name AS "userName", role
      FROM librehr_auth_calendar_feed_token(${hashBearerToken(plainToken)})
    `;
    return rows[0] ?? null;
  }

  /** Records a fetch, at most every few minutes. */
  async recordUsage(tx: TenantTx, id: string): Promise<void> {
    await tx`
      UPDATE calendar_feed_tokens SET last_used_at = now()
      WHERE id = ${id}
        AND (last_used_at IS NULL OR last_used_at
             < now() - make_interval(secs => ${USAGE_WRITE_INTERVAL_SECONDS}))
    `;
  }
}
