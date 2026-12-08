import type { Sql } from "postgres";
import { z } from "zod";
import { hashPassword } from "./password.js";

const input = z.object({
  email: z.string().email(),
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
    const rows = await tx<
      { id: string }[]
    >`UPDATE users SET password_hash = ${passwordHash}, updated_at = now() WHERE email = ${data.email} RETURNING id`;
    const account = rows[0];
    if (!account) return false;
    // TEN-1 (D-10): sessions are deleted through the function, not directly.
    await tx`SELECT public.librehr_auth_revoke_user_sessions(${account.id}::uuid, NULL::text)`;
    await tx`UPDATE password_reset_tokens SET used_at = now()
      WHERE user_id = ${account.id} AND used_at IS NULL`;
    const revoked = await tx<{ id: string; organization_id: string }[]>`
      SELECT id, organization_id FROM librehr_revoke_user_tokens(${account.id}::uuid)`;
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
