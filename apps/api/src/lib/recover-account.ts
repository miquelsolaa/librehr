import type { Sql } from "postgres";
import { z } from "zod";
import { AccountEmailSchema } from "@librehr/contracts";
import { lockAuditOrganizations } from "@librehr/db";
import { hashPassword } from "./password.js";

const input = z.object({
  email: AccountEmailSchema,
  password: z.string().min(8).max(1024),
});

/** Reset one account and invalidate its existing sessions atomically. */
export async function recoverAccount(
  sql: Sql,
  email: string,
  password: string,
): Promise<boolean> {
  const data = input.parse({ email, password });
  const passwordHash = await hashPassword(data.password);
  return sql.begin(async (tx) => {
    // TEN-1 (D-10): the password change, the session and reset-link
    // revocation run in one function (migration 0058).
    const [account] = await tx<{ userId: string | null }[]>`
      SELECT public.librehr_auth_recover_account(${data.email}, ${passwordHash}) AS "userId"`;
    if (!account?.userId) return false;
    const revoked = await tx<{ id: string; organization_id: string }[]>`
      SELECT id, organization_id FROM librehr_revoke_user_tokens(${account.userId}::uuid)`;
    await lockAuditOrganizations(
      tx,
      revoked.map((token) => token.organization_id),
    );
    for (const token of revoked) {
      await tx`SELECT set_config('app.current_org', ${token.organization_id}, true)`;
      await tx`INSERT INTO audit_log
        (organization_id, actor_id, action, resource_type, resource_id)
        VALUES (${token.organization_id}, NULL, 'token.revoke',
          'personal_access_token', ${token.id})`;
    }
    return true;
  });
}
