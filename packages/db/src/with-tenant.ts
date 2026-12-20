import type { Sql, TransactionSql } from "postgres";

export interface TenantContext {
  organizationId: string;
  userId?: string;
  role?: string;
}

/**
 * Branded type representing a transaction executed within an RLS tenant context.
 * Repositories must require this type to ensure RLS session variables are set.
 */
export type TenantTx = TransactionSql & {
  readonly __tenantContext: TenantContext;
};

/**
 * Executes an operation inside a database transaction with app.current_org and app.current_user set.
 * Ensures strict PostgreSQL Row-Level Security isolation.
 */
export async function withTenant<T>(
  sql: Sql,
  ctx: TenantContext,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  const result = await sql.begin(async (rawTx) => {
    // One round trip for every setting (they used to be one statement each).
    // Values are bound parameters; `true` keeps each setting transaction-local.
    // A setting whose value is absent is left out of the statement, not set
    // to an empty string, exactly as before.
    const userSetting = ctx.userId
      ? rawTx`, set_config('app.current_user', ${ctx.userId}, true)`
      : rawTx``;
    const roleSetting = ctx.role
      ? rawTx`, set_config('app.current_role', ${ctx.role}, true)`
      : rawTx``;
    await rawTx`
      SELECT set_config('app.current_org', ${ctx.organizationId}, true)
             ${userSetting}${roleSetting}
    `;

    const tenantTx = rawTx as unknown as TenantTx;
    Object.defineProperty(tenantTx, "__tenantContext", {
      value: ctx,
      writable: false,
      enumerable: false,
    });

    return fn(tenantTx);
  });

  return result as T;
}
