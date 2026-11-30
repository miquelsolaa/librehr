import crypto from "node:crypto";
import postgres, { type Sql } from "postgres";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";

import {
  APP_ROLE,
  APP_ROLE_TEST_PASSWORD,
  OWNER_ROLE,
  OWNER_ROLE_TEST_PASSWORD,
  WORKER_ROLE,
  WORKER_ROLE_TEST_PASSWORD,
  applyWorkerGrants,
  currentDatabase,
  ensureLoginRole,
  ensureWorkerRole,
  withCredentials,
} from "./test-roles.js";

export { APP_ROLE, OWNER_ROLE, WORKER_ROLE } from "./test-roles.js";
// The container's bootstrap superuser. Deliberately not librehr_owner, as in
// production (infra/postgres/init/00-roles.sh): migrations must not run as a
// superuser, or they bypass RLS and bind policies to the wrong role.
const BOOTSTRAP_USER = "librehr_bootstrap";
const BOOTSTRAP_PASSWORD = "librehr_test_password";

export interface TestDatabase {
  /** Bootstrap (superuser) pool: seeds fixtures. */
  sql: Sql;
  /**
   * URL to run migrations with. On a production-like layout (the default)
   * this is the NOSUPERUSER NOBYPASSRLS `librehr_owner` role; on a legacy
   * server whose superuser is itself named `librehr_owner` it is that
   * superuser (see `productionLayout`).
   */
  connectionString: string;
  /** Superuser URL behind `sql`. */
  adminConnectionString: string;
  /** true when migrations run as the NOSUPERUSER owner role, as in production. */
  productionLayout: boolean;
  /**
   * Pool connected as `librehr_app`, bound by RLS like the production API.
   * Call it after migrations; the pool is closed by `close()`.
   */
  appSql: () => Promise<Sql>;
  /**
   * Pool connected as `librehr_worker`, the role worker job handlers use in
   * production. Call it after migrations; the pool is closed by `close()`.
   */
  workerSql: () => Promise<Sql>;
  close: () => Promise<void>;
}

/**
 * A database laid out like a production install (see
 * infra/postgres/init/00-roles.sh): owned by a NOSUPERUSER NOBYPASSRLS role that
 * runs migrations, and used at runtime by `librehr_app`.
 */
export interface RoleSeparatedDatabase {
  /** Superuser pool on the new database, for fixtures only. */
  adminSql: Sql;
  /** Owner role URL; pass it to `runMigrations`. */
  ownerConnectionString: string;
  /** Runtime role pool, as used by the API. */
  appSql: Sql;
  /** Worker role pool, as used by worker job handlers. */
  workerSql: Sql;
  close: () => Promise<void>;
}

/**
 * Hands the database `sql` is connected to over to the owner role, as
 * infra/postgres/init/00-roles.sh does on a fresh install. Idempotent.
 */
async function applyProductionLayout(sql: Sql): Promise<void> {
  await ensureLoginRole(sql, OWNER_ROLE, OWNER_ROLE_TEST_PASSWORD, true);
  await ensureLoginRole(sql, APP_ROLE, APP_ROLE_TEST_PASSWORD, false);
  const database = await currentDatabase(sql);
  await ensureWorkerRole(sql, database);
  await sql.unsafe(`
    ALTER DATABASE "${database}" OWNER TO ${OWNER_ROLE};
    ALTER SCHEMA public OWNER TO ${OWNER_ROLE};
    REVOKE ALL ON DATABASE "${database}" FROM PUBLIC;
    GRANT CONNECT ON DATABASE "${database}" TO ${APP_ROLE};
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
    CREATE EXTENSION IF NOT EXISTS "pgcrypto";
    CREATE EXTENSION IF NOT EXISTS "btree_gist";
  `);
}

/**
 * Whether `sql` is a superuser that is not itself the owner role, i.e. one
 * that can set up the production layout without demoting itself.
 */
async function canApplyProductionLayout(sql: Sql): Promise<boolean> {
  const [row] = await sql<{ user: string; superuser: boolean }[]>`
    SELECT current_user AS user, rolsuper AS superuser
    FROM pg_catalog.pg_roles WHERE rolname = current_user`;
  return !!row && row.superuser && row.user !== OWNER_ROLE;
}

async function buildTestDatabase(
  sql: Sql,
  adminConnectionString: string,
  stop: () => Promise<void>,
): Promise<TestDatabase> {
  const productionLayout = await canApplyProductionLayout(sql);
  if (productionLayout) {
    await applyProductionLayout(sql);
  } else {
    process.stderr.write(
      `Test database: the bootstrap user is not a superuser distinct from ${OWNER_ROLE}; migrations run as the bootstrap user (legacy layout, bypasses RLS).\n`,
    );
  }
  const connectionString = productionLayout
    ? withCredentials(
        adminConnectionString,
        OWNER_ROLE,
        OWNER_ROLE_TEST_PASSWORD,
      )
    : adminConnectionString;

  let app: Sql | null = null;
  let worker: Sql | null = null;
  return {
    sql,
    connectionString,
    adminConnectionString,
    productionLayout,
    appSql: async () => {
      if (!app) {
        await ensureLoginRole(sql, APP_ROLE, APP_ROLE_TEST_PASSWORD, false);
        app = postgres(
          withCredentials(
            adminConnectionString,
            APP_ROLE,
            APP_ROLE_TEST_PASSWORD,
          ),
          { max: 10, idle_timeout: 5 },
        );
      }
      return app;
    },
    workerSql: async () => {
      if (!worker) {
        await ensureWorkerRole(sql, await currentDatabase(sql));
        await applyWorkerGrants(sql);
        worker = postgres(
          withCredentials(
            adminConnectionString,
            WORKER_ROLE,
            WORKER_ROLE_TEST_PASSWORD,
          ),
          { max: 10, idle_timeout: 5 },
        );
      }
      return worker;
    },
    close: async () => {
      if (app) await app.end();
      if (worker) await worker.end();
      await sql.end();
      await stop();
    },
  };
}

export async function getTestDatabase(): Promise<TestDatabase | null> {
  // 1. Direct environment variable (e.g. CI service container or local Postgres).
  // It must be a superuser; the production layout is applied when its name
  // differs from librehr_owner.
  const envUrl =
    process.env["DATABASE_TEST_URL"] || process.env["DATABASE_URL"];
  if (envUrl) {
    try {
      const sql = postgres(envUrl, {
        max: 10,
        idle_timeout: 5,
        onnotice: () => {},
      });
      // Verify connectivity
      await sql`SELECT 1`;
      return await buildTestDatabase(sql, envUrl, async () => {});
    } catch {
      // If explicit url fails, fall through to Testcontainers
    }
  }

  // 2. Try Testcontainers (if Docker daemon is running)
  try {
    return await startPostgresTestContainer();
  } catch (err) {
    process.stderr.write(`Testcontainer startup unavailable: ${String(err)}\n`);
    return null;
  }
}

/** A test database in its own Postgres container, with shell access to it. */
export interface ContainerTestDatabase extends TestDatabase {
  /** Superuser the container was created with (`psql -U`, `pg_dump -U`). */
  superuser: string;
  /**
   * Runs a command inside the container, e.g. `pg_dump`, whose version must
   * match the server's. Resolves with the exit code; it does not throw.
   */
  exec: (
    command: string[],
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
  /** Writes a file inside the container (scripts for `psql -f`). */
  writeFile: (path: string, content: string) => Promise<void>;
}

/**
 * Always starts a dedicated Postgres container, ignoring DATABASE_TEST_URL:
 * for tests that need the server's own client tools (pg_dump, pg_restore,
 * psql). Throws when Docker is unavailable.
 */
export async function startPostgresTestContainer(): Promise<ContainerTestDatabase> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    "postgres:18-alpine",
  )
    .withDatabase("librehr_test")
    .withUsername(BOOTSTRAP_USER)
    .withPassword(BOOTSTRAP_PASSWORD)
    .start();

  const connectionString = container.getConnectionUri();
  const sql = postgres(connectionString, {
    max: 10,
    idle_timeout: 5,
    onnotice: () => {},
  });

  const database = await buildTestDatabase(sql, connectionString, async () => {
    await container.stop();
  });
  return {
    ...database,
    superuser: BOOTSTRAP_USER,
    exec: async (command) => {
      const result = await container.exec(command);
      return {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    },
    writeFile: async (path, content) => {
      await container.copyContentToContainer([{ content, target: path }]);
    },
  };
}

/**
 * URL for the runtime role `librehr_app` on another database of the same
 * server, e.g. one restored from a dump.
 */
export function appRoleConnectionString(
  base: TestDatabase,
  database: string,
): string {
  return withCredentials(
    base.adminConnectionString,
    APP_ROLE,
    APP_ROLE_TEST_PASSWORD,
    database,
  );
}

/**
 * Creates a fresh database on the server behind `base`, owned by a
 * NOSUPERUSER NOBYPASSRLS role, mirroring infra/postgres/init/00-roles.sh.
 * `base` must be a superuser connection; it stays open after `close()`.
 */
export async function createRoleSeparatedDatabase(
  base: TestDatabase,
): Promise<RoleSeparatedDatabase> {
  if (!base.productionLayout) {
    throw new Error(
      `createRoleSeparatedDatabase needs a superuser not named ${OWNER_ROLE} (use Testcontainers or a DATABASE_TEST_URL with another bootstrap user)`,
    );
  }
  await ensureLoginRole(base.sql, OWNER_ROLE, OWNER_ROLE_TEST_PASSWORD, true);
  await ensureLoginRole(base.sql, APP_ROLE, APP_ROLE_TEST_PASSWORD, false);

  const database = `librehr_roles_${crypto.randomBytes(6).toString("hex")}`;
  await base.sql.unsafe(`CREATE DATABASE ${database} OWNER ${OWNER_ROLE}`);

  const adminUrl = new URL(base.adminConnectionString);
  adminUrl.pathname = `/${database}`;
  const adminSql = postgres(adminUrl.toString(), {
    max: 5,
    idle_timeout: 5,
    onnotice: () => {},
  });
  await adminSql.unsafe(`
    ALTER SCHEMA public OWNER TO ${OWNER_ROLE};
    REVOKE ALL ON DATABASE ${database} FROM PUBLIC;
    GRANT CONNECT ON DATABASE ${database} TO ${APP_ROLE};
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
    CREATE EXTENSION IF NOT EXISTS "pgcrypto";
    CREATE EXTENSION IF NOT EXISTS "btree_gist";
  `);
  // Before migrations, so 0051 grants the worker its privileges.
  await ensureWorkerRole(base.sql, database);

  const appSql = postgres(
    withCredentials(
      base.adminConnectionString,
      APP_ROLE,
      APP_ROLE_TEST_PASSWORD,
      database,
    ),
    { max: 10, idle_timeout: 5 },
  );
  const workerSql = postgres(
    withCredentials(
      base.adminConnectionString,
      WORKER_ROLE,
      WORKER_ROLE_TEST_PASSWORD,
      database,
    ),
    { max: 5, idle_timeout: 5 },
  );

  return {
    adminSql,
    appSql,
    workerSql,
    ownerConnectionString: withCredentials(
      base.adminConnectionString,
      OWNER_ROLE,
      OWNER_ROLE_TEST_PASSWORD,
      database,
    ),
    close: async () => {
      await appSql.end();
      await workerSql.end();
      await adminSql.end();
      await base.sql.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    },
  };
}
