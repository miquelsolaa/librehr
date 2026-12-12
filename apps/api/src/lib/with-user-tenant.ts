import { withTenant, type TenantTx } from "@librehr/db";
import type { Sql } from "postgres";

/**
 * `withTenant` for the common case: scope the transaction to the signed-in
 * user's organization and set `app.current_user` to them. Callers that also
 * need a role or another actor use `withTenant` directly.
 */
export function withUserTenant<T>(
  sql: Sql,
  user: { id: string; organizationId: string },
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  return withTenant(
    sql,
    { organizationId: user.organizationId, userId: user.id },
    fn,
  );
}
