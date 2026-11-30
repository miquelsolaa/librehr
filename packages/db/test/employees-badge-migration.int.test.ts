import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_PATH = path.resolve(
  __dirname,
  "../migrations/0050_employees_badge_unique.sql",
);
const CLEARED_ACTION = "employee.kiosk_badge_cleared_by_migration";

// TIM-010: badges are unique per organization and never look like an email
// or an id. 0050 clears colliding and malformed badges per organization, then
// adds the unique index and the format check.
describe("employees.badge_id cleanup and uniqueness (0050)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  let migration: string;

  /** Puts the table back as releases before 0050 left it. */
  async function revertTo0049() {
    await db.adminSql.unsafe(`
      DROP INDEX IF EXISTS employees_org_badge_uidx;
      ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_badge_format_chk;
      CREATE INDEX IF NOT EXISTS employees_badge_idx ON employees (organization_id, badge_id);`);
  }

  async function createOrg(label: string): Promise<string> {
    const id = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug)
      VALUES (${id}, ${label}, ${`${label}-${id.slice(0, 8)}`})`;
    return id;
  }

  /** One employee per badge; returns the ids in the same order. */
  async function seed(
    orgId: string,
    badges: (string | null)[],
    status = "active",
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const badge of badges) {
      const id = randomUUID();
      await db.adminSql`INSERT INTO employees (id, organization_id, first_name, last_name, email, status, badge_id)
        VALUES (${id}, ${orgId}, 'Badge', 'Test', ${`${id}@example.invalid`}, ${status}, ${badge})`;
      ids.push(id);
    }
    return ids;
  }

  async function badgesOf(ids: string[]): Promise<(string | null)[]> {
    const rows = await db.adminSql<{ id: string; badge: string | null }[]>`
      SELECT id, badge_id AS badge FROM employees WHERE id = ANY(${ids}::uuid[])`;
    const byId = new Map(rows.map((r) => [r.id, r.badge]));
    return ids.map((id) => byId.get(id) ?? null);
  }

  async function auditRows(orgId: string) {
    return db.adminSql<
      {
        actor: string | null;
        resourceType: string | null;
        resourceId: string | null;
        metadata: Record<string, unknown> | null;
      }[]
    >`SELECT actor_id AS actor, resource_type AS "resourceType",
             resource_id AS "resourceId", metadata
      FROM audit_log WHERE organization_id = ${orgId} AND action = ${CLEARED_ACTION}`;
  }

  /** Runs 0050 as the owner, in a transaction like the migration runner. */
  async function runMigration(): Promise<string> {
    return owner.begin(async (tx) => {
      await tx.unsafe(migration);
      const [row] = await tx<{ org: string | null }[]>`
        SELECT current_setting('app.current_org', true) AS org`;
      return row?.org ?? "";
    });
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for migration tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    // Applies 0050 to an empty database too.
    await runMigrations(db.ownerConnectionString);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
    migration = fs.readFileSync(MIGRATION_PATH, "utf-8");
  }, 60000);

  beforeEach(revertTo0049);

  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it("clears colliding and malformed badges per organization only", async () => {
    const orgA = await createOrg("badge-a");
    const orgB = await createOrg("badge-b");
    const uuidShaped = randomUUID();
    const a = await seed(orgA, [
      "CARD-1", // collides with the next row
      "CARD-1",
      "CARD-2", // valid and unique: kept
      "jane@example.com", // email-shaped
      uuidShaped, // id-shaped
      "ab", // too short
      "x".repeat(65), // too long
      "with space", // outside the character set
      null,
    ]);
    // A terminated colleague holding a badge still collides.
    const [terminated] = await seed(orgA, ["CARD-9"], "terminated");
    const [active] = await seed(orgA, ["CARD-9"]);
    // The same value in another organization is not a collision.
    const b = await seed(orgB, ["CARD-1", "CARD-3", "a.b_c:d-1"]);

    expect(await runMigration()).toBe("");

    expect(await badgesOf(a)).toEqual([
      null,
      null,
      "CARD-2",
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(await badgesOf([terminated!, active!])).toEqual([null, null]);
    expect(await badgesOf(b)).toEqual(["CARD-1", "CARD-3", "a.b_c:d-1"]);

    // One audit row for the organization that changed, with counts only.
    const rowsA = await auditRows(orgA);
    expect(rowsA).toHaveLength(1);
    expect(rowsA[0]).toMatchObject({
      actor: null,
      resourceType: "employee",
      resourceId: null,
      metadata: { duplicates: 4, invalid: 5, migration: "0050" },
    });
    const serialized = JSON.stringify(rowsA);
    for (const value of ["CARD-1", "CARD-9", "jane", uuidShaped]) {
      expect(serialized).not.toContain(value);
    }
    expect(await auditRows(orgB)).toHaveLength(0);

    // A second run is a no-op.
    expect(await runMigration()).toBe("");
    expect(await badgesOf(b)).toEqual(["CARD-1", "CARD-3", "a.b_c:d-1"]);
    expect(await auditRows(orgA)).toHaveLength(1);
  });

  it("enforces uniqueness per organization and the badge format afterwards", async () => {
    const orgA = await createOrg("badge-c");
    const orgB = await createOrg("badge-d");
    await seed(orgA, ["CARD-1", null]);
    await runMigration();

    await expect(seed(orgA, ["CARD-1"])).rejects.toThrow(
      /employees_org_badge_uidx/,
    );
    await expect(seed(orgA, ["jane@example.com"])).rejects.toThrow(
      /employees_badge_format_chk/,
    );
    await expect(seed(orgA, [randomUUID()])).rejects.toThrow(
      /employees_badge_format_chk/,
    );
    await expect(seed(orgA, ["ab"])).rejects.toThrow(
      /employees_badge_format_chk/,
    );
    // Many employees without a badge, and the same badge in another org.
    await expect(seed(orgA, [null, null])).resolves.toHaveLength(2);
    await expect(seed(orgB, ["CARD-1"])).resolves.toHaveLength(1);

    const indexes = await db.adminSql<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE tablename = 'employees' AND indexname LIKE 'employees_%badge%'`;
    expect(indexes.map((i) => i.name)).toEqual(["employees_org_badge_uidx"]);

    const [constraint] = await db.adminSql<{ validated: boolean }[]>`
      SELECT convalidated AS validated FROM pg_constraint
      WHERE conname = 'employees_badge_format_chk'`;
    expect(constraint?.validated).toBe(true);

    const [forced] = await db.adminSql<{ forced: boolean }[]>`
      SELECT relforcerowsecurity AS forced FROM pg_class WHERE relname = 'employees'`;
    expect(forced?.forced).toBe(true);
  });

  it("lets the runtime role read badges only in its own tenant afterwards", async () => {
    const orgA = await createOrg("badge-e");
    const orgB = await createOrg("badge-f");
    await seed(orgA, ["SHARED-1"]);
    await seed(orgB, ["SHARED-1"]);
    await runMigration();

    const rows = await db.appSql.begin(async (tx) => {
      await tx`SELECT set_config('app.current_org', ${orgA}, true)`;
      return tx<{ org: string }[]>`
        SELECT organization_id AS org FROM employees WHERE badge_id = 'SHARED-1'`;
    });
    expect(rows.map((r) => r.org)).toEqual([orgA]);
  });
});
