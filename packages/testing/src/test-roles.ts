import type { Sql } from "postgres";

/** Runtime role the API uses in production (NOSUPERUSER, NOBYPASSRLS). */
export const APP_ROLE = "librehr_app";
/** Schema owner that runs migrations in production (NOSUPERUSER, NOBYPASSRLS). */
export const OWNER_ROLE = "librehr_owner";
/**
 * Runtime role of worker job handlers (NOSUPERUSER, NOBYPASSRLS, NOINHERIT
 * except for its membership in librehr_app; grants from migration 0051).
 */
export const WORKER_ROLE = "librehr_worker";
// Matches the role created by migration 0015 and the dev compose file.
export const APP_ROLE_TEST_PASSWORD = "librehr_dev_password";
export const OWNER_ROLE_TEST_PASSWORD = "librehr_test_owner_password";
export const WORKER_ROLE_TEST_PASSWORD = "librehr_test_worker_password";

export function withCredentials(
  connectionString: string,
  user: string,
  password: string,
  database?: string,
): string {
  const url = new URL(connectionString);
  url.username = user;
  url.password = password;
  if (database) url.pathname = `/${database}`;
  return url.toString();
}

export async function ensureLoginRole(
  sql: Sql,
  role: string,
  password: string,
  resetPassword: boolean,
): Promise<void> {
  // Role names are module constants, never user input.
  await sql.unsafe(`
    DO $$
    BEGIN
      CREATE ROLE ${role} WITH LOGIN PASSWORD '${password}';
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
  `);
  await sql.unsafe(
    `ALTER ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS${
      resetPassword ? ` PASSWORD '${password}'` : ""
    }`,
  );
}

/**
 * Creates `librehr_worker` as infra/postgres/init/00-roles.sh does: it
 * inherits librehr_app through that one membership (no SET ROLE) and nothing
 * else. Then applies the grants of migration 0051 when it already ran (a
 * no-op otherwise: 0051 grants them itself). Idempotent.
 */
export async function ensureWorkerRole(
  sql: Sql,
  database: string,
): Promise<void> {
  await ensureLoginRole(sql, APP_ROLE, APP_ROLE_TEST_PASSWORD, false);
  await ensureLoginRole(sql, WORKER_ROLE, WORKER_ROLE_TEST_PASSWORD, true);
  await sql.unsafe(`
    ALTER ROLE ${WORKER_ROLE} WITH NOINHERIT;
    GRANT ${APP_ROLE} TO ${WORKER_ROLE} WITH INHERIT TRUE, SET FALSE;
    GRANT CONNECT ON DATABASE "${database}" TO ${WORKER_ROLE};
  `);
}

/** Runs migration 0051's grant function on the database `sql` is connected to, if defined. */
export async function applyWorkerGrants(sql: Sql): Promise<void> {
  const [row] = await sql<{ fn: string | null }[]>`
    SELECT to_regprocedure('public.librehr_grant_worker_privileges()')::text AS fn`;
  if (row?.fn) await sql`SELECT public.librehr_grant_worker_privileges()`;
}

export async function currentDatabase(sql: Sql): Promise<string> {
  const [row] = await sql<{ db: string }[]>`SELECT current_database() AS db`;
  if (!row?.db) throw new Error("could not determine the test database");
  return row.db;
}
