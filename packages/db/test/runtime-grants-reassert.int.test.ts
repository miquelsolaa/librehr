import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  APP_ROLE,
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "../migrations");
const MIGRATION = "0052_runtime_role_grants_reassert.sql";
const migrationSql = fs.readFileSync(
  path.join(MIGRATIONS_DIR, MIGRATION),
  "utf-8",
);

const APPEND_ONLY_TABLES = [
  "time_events",
  "leave_ledger",
  "audit_log",
  "timesheet_closures",
];
const PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"];

interface Snapshot {
  tables: Record<string, string[]>;
  schemaUsage: boolean;
  defaults: string[];
}

// sec-db finding 6 (D12): 0015 swallowed every error of its GRANT block.
// 0052 re-asserts those grants without widening anything a later migration
// narrowed. The database is migrated only up to 0052, so a later migration
// that restricts a new table does not change what this test expects.
describe("runtime role grants re-asserted (0052)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  let intact: Snapshot;

  const snapshot = async (): Promise<Snapshot> => {
    const rows = await owner<{ relname: string; privs: string[] }[]>`
      SELECT c.relname,
             ARRAY(
               SELECT p FROM unnest(${PRIVILEGES}::text[]) AS p
               WHERE has_table_privilege(${APP_ROLE}, c.oid, p)
             ) AS privs
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p', 'S')
        AND c.relname <> 'librehr_migrations'
      ORDER BY c.relname`;
    const [schema] = await owner<{ usage: boolean }[]>`
      SELECT has_schema_privilege(${APP_ROLE}, 'public', 'USAGE') AS usage`;
    const defaults = await owner<{ acl: string }[]>`
      SELECT defaclobjtype::text || ':' || defaclacl::text AS acl
      FROM pg_default_acl
      WHERE defaclnamespace = 'public'::regnamespace
      ORDER BY 1`;
    return {
      tables: Object.fromEntries(rows.map((r) => [r.relname, r.privs])),
      schemaUsage: schema?.usage ?? false,
      defaults: defaults.map((d) => d.acl),
    };
  };

  const applyMigration = () => owner.begin((tx) => tx.unsafe(migrationSql));

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for role grant tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql") && f <= MIGRATION)
      .sort();
    for (const file of files) {
      const content = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf-8");
      await owner.begin((tx) => tx.unsafe(content));
    }
    intact = await snapshot();
  }, 120000);

  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it("leaves a correctly migrated database as it was", async () => {
    expect(intact.tables["employees"]).toEqual([
      "SELECT",
      "INSERT",
      "UPDATE",
      "DELETE",
    ]);
    expect(intact.tables["sso_login_requests"]).toEqual([]);
    for (const table of APPEND_ONLY_TABLES) {
      expect(intact.tables[table], table).toEqual(["SELECT", "INSERT"]);
    }

    await applyMigration();
    expect(await snapshot()).toEqual(intact);
  });

  it("restores the grants when 0015's block was skipped", async () => {
    // What an install looks like when 0015's GRANT block failed and the
    // exception handler swallowed it.
    await owner.unsafe(`
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${APP_ROLE};
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${APP_ROLE};
      REVOKE USAGE ON SCHEMA public FROM ${APP_ROLE};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM ${APP_ROLE};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ${APP_ROLE};
    `);
    const skipped = await snapshot();
    expect(skipped.tables["employees"]).toEqual([]);
    expect(skipped.defaults).toEqual([]);

    await applyMigration();
    expect(await snapshot()).toEqual(intact);
  });

  it("narrows tables back after an operator re-granted everything", async () => {
    // The broad grant of the upgrade guide's role script, re-run after the
    // migrations that restrict individual tables.
    await owner.unsafe(`
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE
        ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};
    `);
    const widened = await snapshot();
    expect(widened.tables["time_events"]).toContain("UPDATE");
    expect(widened.tables["sso_login_requests"]).toContain("SELECT");

    await applyMigration();
    const after = await snapshot();
    expect(after).toEqual(intact);
    for (const table of APPEND_ONLY_TABLES) {
      for (const privilege of ["UPDATE", "DELETE", "TRUNCATE"]) {
        expect(after.tables[table], `${table} ${privilege}`).not.toContain(
          privilege,
        );
      }
    }
  });

  it("still refuses UPDATE and DELETE on append-only tables to the runtime role", async () => {
    await applyMigration();
    for (const table of APPEND_ONLY_TABLES) {
      await expect(
        db.appSql.unsafe(
          `UPDATE ${table} SET organization_id = organization_id`,
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        db.appSql.unsafe(`DELETE FROM ${table}`),
      ).rejects.toMatchObject({ code: "42501" });
    }
  });
});
