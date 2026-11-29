type DoctorSql = {
  (query: TemplateStringsArray): Promise<Record<string, unknown>[]>;
  end: (opts?: unknown) => Promise<void>;
};

/** host:port/database only: never the user or password of the URL. */
function describeDatabase(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || "5432"}${parsed.pathname}`;
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

interface DoctorCheck {
  name: string;
  status: "pass" | "warn" | "fail";
  message: string;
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
        const [pgVer] = await sql`SHOW server_version;`;
        checks.push({
          name: "PostgreSQL Connection",
          status: "pass",
          message: `Connected to ${dbLabel} (PostgreSQL ${String(pgVer?.["server_version"])})`,
        });
        // Tenant tables (with organization_id) must have RLS enabled and
        // forced. sessions and sso_login_requests are global by design
        // (see infra/scripts/verify-restore.sql, which checks much more).
        const unforced = await sql`
          SELECT c.relname AS name
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_attribute a ON a.attrelid = c.oid
            AND a.attname = 'organization_id' AND NOT a.attisdropped
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            AND c.relname NOT IN ('sessions', 'sso_login_requests')
            AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
          ORDER BY 1`;
        const [tenantTables] = await sql`
          SELECT count(*)::int AS n FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            AND a.attname = 'organization_id' AND NOT a.attisdropped`;
        const tenantCount = Number(tenantTables?.["n"] ?? 0);
        if (tenantCount === 0) {
          checks.push({
            name: "Row-Level Security",
            status: "warn",
            message: "No tenant tables found: run 'pnpm db:migrate' first",
          });
        } else if (unforced.length > 0) {
          checks.push({
            name: "Row-Level Security",
            status: "fail",
            message: `Not enabled and forced on: ${unforced.map((r) => String(r["name"])).join(", ")}`,
          });
        } else {
          checks.push({
            name: "Row-Level Security",
            status: "pass",
            message: `Enabled and forced on all ${tenantCount} tenant tables`,
          });
        }
      } catch {
        checks.push({
          name: "PostgreSQL Database",
          status: "warn",
          message: `Database offline at ${dbLabel} (run 'pnpm infra:up' to launch local dev Postgres)`,
        });
      } finally {
        await sql.end({ timeout: 1 }).catch(() => {});
      }
    }
  } catch {
    checks.push({
      name: "PostgreSQL Database",
      status: "warn",
      message: `Database offline at ${dbLabel} (run 'pnpm infra:up' to launch local dev Postgres)`,
    });
  }

  // 4. Print Summary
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
