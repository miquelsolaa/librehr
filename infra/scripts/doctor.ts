import {
  devPasswordCheck,
  probeDevPasswordLogins,
} from "../../packages/db/src/dev-password-probe.js";

import {
  checkRowLevelSecurity,
  type DoctorCheck,
  type DoctorSql,
} from "./doctor-rls.js";

/** host:port/database only: never the user or password of the URL. */
function describeDatabase(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || "5432"}${parsed.pathname}`;
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

interface WorkerRoleRow {
  superuser: boolean;
  bypassrls: boolean;
  member_of_app: boolean;
  member_of_owner: boolean;
  owned_objects: number;
}

const WORKER_ROLE_CHECK = "Worker database role";

/**
 * librehr_worker (sec-db finding 1, migration 0051) must exist and be a plain
 * RLS-bound role: no superuser, no BYPASSRLS, not the owner of any object or
 * database and not a member of librehr_owner, or worker job handlers could
 * lift the append-only and RLS protections.
 */
function checkWorkerRole(row: WorkerRoleRow | undefined): DoctorCheck {
  if (!row) {
    return {
      name: WORKER_ROLE_CHECK,
      status: "warn",
      message:
        "librehr_worker does not exist; run infra/scripts/create-worker-role.sh as the bootstrap superuser (docs/guides/upgrading.md)",
    };
  }
  const problems: string[] = [];
  if (row.superuser) problems.push("is a superuser");
  if (row.bypassrls) problems.push("has BYPASSRLS");
  if (row.owned_objects > 0) problems.push("owns database objects");
  if (row.member_of_owner) problems.push("is a member of librehr_owner");
  if (problems.length > 0) {
    return {
      name: WORKER_ROLE_CHECK,
      status: "fail",
      message: `librehr_worker ${problems.join(", ")}; re-run infra/scripts/create-worker-role.sh`,
    };
  }
  if (!row.member_of_app) {
    return {
      name: WORKER_ROLE_CHECK,
      status: "fail",
      message:
        "librehr_worker does not inherit librehr_app; run infra/scripts/create-worker-role.sh",
    };
  }
  return {
    name: WORKER_ROLE_CHECK,
    status: "pass",
    message: "librehr_worker exists, is bound by RLS and owns nothing",
  };
}

async function runDoctor(): Promise<void> {
  process.stdout.write("Running LibreHR Environment & Health Doctor...\n\n");
  const checks: DoctorCheck[] = [];

  // 1. Node.js version check
  const nodeVersion = process.version;
  const major = parseInt(nodeVersion.slice(1).split(".")[0] ?? "0", 10);
  if (major >= 22) {
    checks.push({
      name: "Node.js Version",
      status: "pass",
      message: `${nodeVersion} (meets requirement >= 22.0.0)`,
    });
  } else {
    checks.push({
      name: "Node.js Version",
      status: "fail",
      message: `${nodeVersion} is below required >= 22.0.0`,
    });
  }

  // 2. Secret and Environment checks
  const authSecret = process.env["BETTER_AUTH_SECRET"];
  if (authSecret && authSecret.length >= 32) {
    checks.push({
      name: "BETTER_AUTH_SECRET",
      status: "pass",
      message: "Configured with adequate length (>= 32 chars)",
    });
  } else {
    checks.push({
      name: "BETTER_AUTH_SECRET",
      status: "warn",
      message:
        "BETTER_AUTH_SECRET is unset or under 32 chars (required for production auth encryption)",
    });
  }

  // 3. Database connectivity and forced row-level security
  const dbUrl =
    process.env["DATABASE_URL"] ??
    "postgres://librehr:librehr_dev_password@localhost:5432/librehr";
  const dbLabel = describeDatabase(dbUrl);
  try {
    const postgresModule =
      (await import("../../packages/db/node_modules/postgres/src/index.js").catch(
        () => null,
      )) as {
        default?: (url: string, opts?: unknown) => DoctorSql;
      } | null;
    if (!postgresModule?.default) {
      checks.push({
        name: "PostgreSQL Database",
        status: "warn",
        message: `Database driver not initialized in root workspace. Run 'pnpm db:migrate' to test DB.`,
      });
    } else {
      const sql = postgresModule.default(dbUrl, {
        max: 1,
        connect_timeout: 2,
        idle_timeout: 1,
      });
      try {
        const [pgVer] = await sql<{
          server_version: string;
        }>`SHOW server_version;`;
        checks.push({
          name: "PostgreSQL Connection",
          status: "pass",
          message: `Connected to ${dbLabel} (PostgreSQL ${String(pgVer?.["server_version"])})`,
        });
        checks.push(await checkRowLevelSecurity(sql));
        // pg_roles, pg_class, pg_proc and pg_database are readable by any role.
        const [workerRole] = await sql<WorkerRoleRow>`
          SELECT r.rolsuper AS superuser,
                 r.rolbypassrls AS bypassrls,
                 CASE WHEN EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_app')
                   THEN pg_has_role(r.oid, 'librehr_app', 'USAGE') ELSE false END AS member_of_app,
                 CASE WHEN EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_owner')
                   THEN pg_has_role(r.oid, 'librehr_owner', 'MEMBER') ELSE false END AS member_of_owner,
                 ((SELECT count(*) FROM pg_class WHERE relowner = r.oid)
                   + (SELECT count(*) FROM pg_proc WHERE proowner = r.oid)
                   + (SELECT count(*) FROM pg_namespace WHERE nspowner = r.oid)
                   + (SELECT count(*) FROM pg_database WHERE datdba = r.oid))::int AS owned_objects
          FROM pg_roles r WHERE r.rolname = 'librehr_worker'`;
        checks.push(checkWorkerRole(workerRole));
      } catch {
        checks.push({
          name: "PostgreSQL Database",
          status: "warn",
          message: `Database offline at ${dbLabel} (run 'pnpm infra:up' to launch local dev Postgres)`,
        });
      } finally {
        await sql.end({ timeout: 1 }).catch(() => {});
      }

      // 4. Development password (sec-db finding 6, migration 0052). Migration
      // 0015 created librehr_app with it when the role was missing, and a
      // migration cannot rotate passwords, so try it against the configured
      // server. Development installs use it on purpose.
      if (process.env["NODE_ENV"] === "production") {
        const connect = postgresModule.default;
        const probes = await probeDevPasswordLogins(dbUrl, async (url) => {
          const probe = connect(url, {
            max: 1,
            connect_timeout: 2,
            idle_timeout: 1,
            onnotice: () => {},
          });
          try {
            await probe`SELECT 1`;
          } finally {
            await probe.end({ timeout: 1 }).catch(() => {});
          }
        });
        checks.push({
          name: "Development database password",
          ...devPasswordCheck(probes),
        });
      }
    }
  } catch {
    checks.push({
      name: "PostgreSQL Database",
      status: "warn",
      message: `Database offline at ${dbLabel} (run 'pnpm infra:up' to launch local dev Postgres)`,
    });
  }

  // 5. Print Summary
  let hasFailures = false;
  for (const c of checks) {
    const symbol =
      c.status === "pass" ? "[OK]" : c.status === "warn" ? "[WARN]" : "[FAIL]";
    process.stdout.write(`${symbol.padEnd(8)} ${c.name}: ${c.message}\n`);
    if (c.status === "fail") {
      hasFailures = true;
    }
  }

  process.stdout.write("\n");
  if (hasFailures) {
    process.stdout.write(
      "Doctor found critical configuration issues. Please fix them above.\n",
    );
    process.exit(1);
  } else {
    process.stdout.write("Doctor check completed successfully.\n");
  }
}

void runDoctor();
