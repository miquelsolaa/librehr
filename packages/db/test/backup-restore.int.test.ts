import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  appRoleConnectionString,
  createRoleSeparatedDatabase,
  startPostgresTestContainer,
  type ContainerTestDatabase,
  type RoleSeparatedDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant } from "../src/with-tenant.js";
import { seedDevDatabase } from "../seeds/dev.js";

// NFR-8 (documented backup/restore). The dump and restore below follow
// infra/scripts/backup.sh and restore.sh, run with the server's own client
// tools inside the container, and use the same SQL files they use.
const scriptsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../infra/scripts",
);
const RESTORE_PREPARE_SQL = fs.readFileSync(
  path.join(scriptsDir, "restore-prepare.sql"),
  "utf-8",
);
const VERIFY_RESTORE_SQL = fs.readFileSync(
  path.join(scriptsDir, "verify-restore.sql"),
  "utf-8",
);

const SCHEMAS = ["public", "pgboss"];

/** Owners, ACLs, RLS flags, policies, default privileges and row data. */
async function snapshot(sql: Sql): Promise<Record<string, unknown>> {
  const relations = await sql`
    SELECT n.nspname || '.' || c.relname AS name, c.relkind::text AS kind,
      pg_get_userbyid(c.relowner) AS owner,
      c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
      array(SELECT format('%s:%s:%s', coalesce(pg_get_userbyid(nullif(a.grantee, 0)), 'PUBLIC'),
                          a.privilege_type, a.is_grantable)
            -- NULL means the default ACL; pg_dump omits an explicit one that
            -- equals it (0049's REVOKE leaves owner-only), so compare effective.
            FROM aclexplode(coalesce(c.relacl, acldefault(
              CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", c.relowner))) a
            ORDER BY 1) AS acl
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ANY(${SCHEMAS}) AND c.relkind IN ('r','p','v','m','S','f')
    ORDER BY 1`;
  const functions = await sql`
    SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS name,
      pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS security_definer,
      array(SELECT format('%s:%s', coalesce(pg_get_userbyid(nullif(a.grantee, 0)), 'PUBLIC'), a.privilege_type)
            FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a ORDER BY 1) AS acl
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = ANY(${SCHEMAS})
      AND NOT EXISTS (SELECT FROM pg_depend d
                      WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    ORDER BY 1`;
  const schemas = await sql`
    SELECT nspname AS name, pg_get_userbyid(nspowner) AS owner,
      array(SELECT format('%s:%s', coalesce(pg_get_userbyid(nullif(a.grantee, 0)), 'PUBLIC'), a.privilege_type)
            FROM aclexplode(nspacl) a ORDER BY 1) AS acl
    FROM pg_namespace WHERE nspname = ANY(${SCHEMAS}) ORDER BY 1`;
  const defaultAcls = await sql`
    SELECT pg_get_userbyid(defaclrole) AS role, coalesce(defaclnamespace::regnamespace::text, '') AS schema,
      defaclobjtype::text AS type, defaclacl::text AS acl
    FROM pg_default_acl ORDER BY 1, 2, 3`;
  const policies = await sql`
    SELECT schemaname, tablename, policyname, roles::text, cmd, qual, with_check
    FROM pg_policies WHERE schemaname = ANY(${SCHEMAS}) ORDER BY 1, 2, 3`;
  const tables = await sql<{ name: string }[]>`
    SELECT format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ANY(${SCHEMAS}) AND c.relkind IN ('r','p') ORDER BY 1`;
  const data: Record<string, string> = {};
  for (const { name } of tables) {
    // Table names come from the catalog above, quoted with %I.
    const [row] = await sql.unsafe<{ n: number; digest: string | null }[]>(
      `SELECT count(*)::int AS n, md5(string_agg(t::text, ',' ORDER BY t::text)) AS digest FROM ${name} t`,
    );
    data[name] = `${row?.n}:${row?.digest ?? ""}`;
  }
  return { relations, functions, schemas, defaultAcls, policies, data };
}

describe("backup and restore keep owners, grants and RLS (NFR-8)", () => {
  let base: ContainerTestDatabase;
  let db: RoleSeparatedDatabase;
  let source: string;
  let before: Record<string, unknown>;
  let orgA: string;
  const orgB = "b9000000-0000-0000-0000-00000000000b";
  const pools: Sql[] = [];

  function adminPool(database: string): Sql {
    const url = new URL(base.adminConnectionString);
    url.pathname = `/${database}`;
    const sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
    pools.push(sql);
    return sql;
  }

  function appPool(database: string): Sql {
    const sql = postgres(appRoleConnectionString(base, database), { max: 2 });
    pools.push(sql);
    return sql;
  }

  async function run(command: string[]): Promise<{
    exitCode: number;
    stderr: string;
  }> {
    return base.exec(command);
  }

  async function mustRun(command: string[]): Promise<void> {
    const result = await run(command);
    if (result.exitCode !== 0) {
      throw new Error(
        `${command[0]} failed (${result.exitCode}): ${result.stderr}`,
      );
    }
  }

  /**
   * Dumps `source` and restores it into `target` after restore-prepare.sql.
   * "old" is what backup.sh/restore.sh did before: a plain dump without
   * owners or privileges, replayed with psql. "new" is the custom-format dump
   * with owners and grants, restored with pg_restore as the superuser.
   */
  async function dumpAndRestore(target: string, mode: "old" | "new") {
    const file = `/tmp/${target}.dump`;
    const psql = ["psql", "-U", base.superuser, "-v", "ON_ERROR_STOP=1", "-q"];
    const dump = ["pg_dump", "-U", base.superuser, "-d", source, "-f", file];
    await mustRun(
      mode === "old"
        ? [...dump, "--format=plain", "--no-owner", "--no-privileges"]
        : [...dump, "--format=custom"],
    );
    await mustRun([
      ...psql,
      "-d",
      "postgres",
      "-v",
      `db_name=${target}`,
      "-f",
      "/tmp/restore-prepare.sql",
    ]);
    await mustRun(
      mode === "old"
        ? [...psql, "-d", target, "--single-transaction", "-f", file]
        : [
            "pg_restore",
            "-U",
            base.superuser,
            "-d",
            target,
            "--exit-on-error",
            "--single-transaction",
            file,
          ],
    );
  }

  function verify(database: string) {
    return run([
      "psql",
      "-U",
      base.superuser,
      "-d",
      database,
      "-v",
      "ON_ERROR_STOP=1",
      "-q",
      "-f",
      "/tmp/verify-restore.sql",
    ]);
  }

  beforeAll(async () => {
    base = await startPostgresTestContainer();
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    await seedDevDatabase(db.ownerConnectionString, { NODE_ENV: "test" });

    const [current] = await db.adminSql<
      { db: string }[]
    >`SELECT current_database() AS db`;
    source = current!.db;
    const [org] = await db.adminSql<
      { id: string }[]
    >`SELECT id FROM organizations WHERE slug = 'acme-serveis'`;
    orgA = org!.id;
    await db.adminSql`INSERT INTO organizations (id, name, slug) VALUES (${orgB}, 'B', 'backup-b')`;
    await withTenant(db.adminSql, { organizationId: orgB }, async (tx) => {
      await tx`INSERT INTO employees (organization_id, first_name, last_name, email)
        VALUES (${orgB}, 'Bea', 'Beta', 'bea@example.invalid')`;
    });
    // pg-boss creates its schema at worker start, as the owner role.
    const owner = postgres(db.ownerConnectionString, {
      max: 1,
      onnotice: () => {},
    });
    await owner.unsafe(`CREATE SCHEMA pgboss; CREATE TABLE pgboss.job (id bigint PRIMARY KEY);
      INSERT INTO pgboss.job VALUES (1);`);
    await owner.end();

    await base.writeFile("/tmp/restore-prepare.sql", RESTORE_PREPARE_SQL);
    await base.writeFile("/tmp/verify-restore.sql", VERIFY_RESTORE_SQL);
    before = await snapshot(db.adminSql);
  }, 180000);

  afterAll(async () => {
    for (const pool of pools) await pool.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it("verify-restore.sql passes on the migrated source database", async () => {
    const result = await verify(source);
    expect(result.stderr).toContain("look correct");
    expect(result.exitCode).toBe(0);
  });

  it("rejects direct runtime reads of the audit links or notice outbox", async () => {
    const admin = adminPool(source);
    await admin`GRANT SELECT ON audit_chain_links, notice_email_outbox TO librehr_app`;
    try {
      const result = await verify(source);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(
        /librehr_app can SELECT from audit_chain_links/,
      );
      expect(result.stderr).toMatch(
        /librehr_app can SELECT from notice_email_outbox/,
      );
    } finally {
      await admin`REVOKE SELECT ON audit_chain_links, notice_email_outbox FROM librehr_app`;
    }
  });

  it("rejects runtime reads of the webhook outbox and a missing INSERT grant", async () => {
    const admin = adminPool(source);
    await admin`GRANT SELECT ON webhook_delivery_outbox TO librehr_app`;
    await admin`REVOKE INSERT ON webhook_delivery_outbox FROM librehr_app`;
    try {
      const result = await verify(source);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(
        /librehr_app can SELECT from webhook_delivery_outbox/,
      );
      expect(result.stderr).toMatch(
        /librehr_app cannot INSERT into webhook_delivery_outbox/,
      );
    } finally {
      await admin`REVOKE SELECT ON webhook_delivery_outbox FROM librehr_app`;
      await admin`GRANT INSERT ON webhook_delivery_outbox TO librehr_app`;
    }
  });

  it("the old --no-owner --no-privileges dump loses owners and grants (negative control)", async () => {
    await dumpAndRestore("restored_old_flags", "old");

    const after = await snapshot(adminPool("restored_old_flags"));
    expect(after["data"]).toEqual(before["data"]);
    expect(after["relations"]).not.toEqual(before["relations"]);
    expect(after["functions"]).not.toEqual(before["functions"]);

    // The runtime role can no longer read anything, even in its tenant.
    const app = appPool("restored_old_flags");
    await expect(
      withTenant(
        app,
        { organizationId: orgA },
        (tx) => tx`SELECT count(*) FROM employees`,
      ),
    ).rejects.toThrow(/permission denied/);

    const result = await verify("restored_old_flags");
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/is owned by librehr_bootstrap/);
    expect(result.stderr).toMatch(/librehr_app cannot SELECT from employees/);
    expect(result.stderr).toMatch(
      /SECURITY DEFINER function .* is executable by PUBLIC/,
    );
  }, 120000);

  it("the new dump and restore keep owners, grants, RLS and data", async () => {
    await dumpAndRestore("restored", "new");

    const after = await snapshot(adminPool("restored"));
    expect(after).toEqual(before);

    const result = await verify("restored");
    expect(result.stderr).toContain("look correct");
    expect(result.exitCode).toBe(0);

    const app = appPool("restored");
    const counts = await withTenant(
      app,
      { organizationId: orgA },
      (tx) =>
        tx<{ own: number; other: number; events: number }[]>`
        SELECT (SELECT count(*)::int FROM employees WHERE organization_id = ${orgA}) AS own,
               (SELECT count(*)::int FROM employees WHERE organization_id = ${orgB}) AS other,
               (SELECT count(*)::int FROM time_events) AS events`,
    );
    expect(counts[0]?.own).toBeGreaterThan(0);
    expect(counts[0]?.other).toBe(0);
    expect(counts[0]?.events).toBeGreaterThan(0);

    await expect(
      withTenant(
        app,
        { organizationId: orgA },
        (tx) => tx`UPDATE time_events SET reason = reason`,
      ),
    ).rejects.toThrow(/permission denied/);
  }, 120000);
});
