import type { Sql } from "postgres";
import { AccountEmailSchema } from "@librehr/contracts";
import { lockAuditOrganizations } from "@librehr/db";

/**
 * The operator's reset of a lost second factor (AUTH-003), for accounts an
 * administrator cannot reset: their own, a sole admin's, or one that belongs
 * to several organizations. Clears the factor, ends every session and
 * personal access token, and writes `auth.2fa.reset` (no named actor) in
 * each organization of the account, all in one transaction. Returns false
 * when no account has the address.
 */
export async function resetTwoFactor(
  sql: Sql,
  email: string,
): Promise<boolean> {
  const address = AccountEmailSchema.parse(email);
  return sql.begin(async (tx) => {
    // Migration 0081: clears the factor, deletes the sessions, and lists the
    // account's organizations (one row with a null organization if none).
    const rows = await tx<{ userId: string; organizationId: string | null }[]>`
      SELECT user_id AS "userId", organization_id AS "organizationId"
      FROM public.librehr_auth_reset_two_factor(${address})`;
    const userId = rows[0]?.userId;
    if (!userId) return false;
    const revoked = await tx<{ id: string; organization_id: string }[]>`
      SELECT id, organization_id FROM librehr_revoke_user_tokens(${userId}::uuid)`;
    const organizations = [
      ...new Set(
        rows
          .map((row) => row.organizationId)
          .filter((id): id is string => id !== null),
      ),
    ];
    await lockAuditOrganizations(tx, organizations);
    for (const organizationId of organizations) {
      const tokensRevoked = revoked.filter(
        (token) => token.organization_id === organizationId,
      ).length;
      await tx`SELECT set_config('app.current_org', ${organizationId}, true)`;
      await tx`INSERT INTO audit_log
        (organization_id, actor_id, action, resource_type, resource_id, metadata)
        VALUES (${organizationId}, NULL, 'auth.2fa.reset', 'user', ${userId},
          ${tx.json({ operator: true, tokensRevoked })})`;
    }
    return true;
  });
}
