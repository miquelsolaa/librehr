/** The slice of a postgres.js client the doctor uses. */
export type DoctorSql = {
  <Row = Record<string, unknown>>(query: TemplateStringsArray): Promise<Row[]>;
  end: (opts?: unknown) => Promise<void>;
};

export interface DoctorCheck {
  name: string;
  status: "pass" | "warn" | "fail";
  message: string;
}

/**
 * Tenant tables (with organization_id) must have RLS enabled and forced.
 * sessions is global by design (see infra/scripts/verify-restore.sql, which
 * checks much more).
 */
export async function checkRowLevelSecurity(
  sql: DoctorSql,
): Promise<DoctorCheck> {
  const name = "Row-Level Security";
  const unforced = await sql<{ name: string }>`
    SELECT c.relname AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid
      AND a.attname = 'organization_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname <> 'sessions'
      AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
    ORDER BY 1`;
  const [tenantTables] = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND a.attname = 'organization_id' AND NOT a.attisdropped`;
  const tenantCount = Number(tenantTables?.n ?? 0);
  if (tenantCount === 0)
    return {
      name,
      status: "warn",
      message: "No tenant tables found: run 'pnpm db:migrate' first",
    };
  if (unforced.length > 0)
    return {
      name,
      status: "fail",
      message: `Not enabled and forced on: ${unforced.map((r) => r.name).join(", ")}`,
    };
  return {
    name,
    status: "pass",
    message: `Enabled and forced on all ${tenantCount} tenant tables`,
  };
}
