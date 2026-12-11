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
  "../migrations/0074_employees_org_user_unique.sql",
);
const UNLINKED_ACTION = "employee.user_unlinked_by_migration";

// AUTH-005: one linked employee record per organization and user. 0074
// unlinks the extra records of a user (never deletes them), then adds the
// unique index.
describe("employees (organization, user) cleanup and uniqueness (0074)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  let migration: string;

  /** Puts the table back as releases before 0074 left it. */
  async function revertTo0072() {
    await db.adminSql.unsafe(`
      DROP INDEX IF EXISTS employees_org_user_uidx;
      CREATE INDEX IF NOT EXISTS employees_org_user_idx ON employees (organization_id, user_id);`);
  }

  async function createOrg(label: string): Promise<string> {
    const id = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug)
      VALUES (${id}, ${label}, ${`${label}-${id.slice(0, 8)}`})`;
    return id;
  }

  async function createUser(): Promise<string> {
    const id = randomUUID();
    await db.adminSql`INSERT INTO users (id, email, name)
      VALUES (${id}, ${`${id}@example.invalid`}, 'Dup Test')`;
    return id;
  }

  /** An employee record created `ageDays` ago; returns its id. */
  async function employee(
    orgId: string,
    userId: string | null,
    ageDays: number,
    status = "active",
  ): Promise<string> {
    const id = randomUUID();
    await db.adminSql`INSERT INTO employees
        (id, organization_id, user_id, first_name, last_name, email, phone, status, created_at)
      VALUES (${id}, ${orgId}, ${userId}, 'Dup', 'Test',
              ${`${id}@example.invalid`}, '600000000', ${status},
              now() - make_interval(days => ${ageDays}))`;
    return id;
  }

  async function employment(orgId: string, employeeId: string) {
    await db.adminSql`INSERT INTO employments
        (organization_id, employee_id, job_title, start_date)
      VALUES (${orgId}, ${employeeId}, 'Tester', '2030-01-01')`;
  }

  async function linksOf(ids: string[]): Promise<(string | null)[]> {
    const rows = await db.adminSql<{ id: string; userId: string | null }[]>`
      SELECT id, user_id AS "userId" FROM employees WHERE id = ANY(${ids}::uuid[])`;
    const byId = new Map(rows.map((r) => [r.id, r.userId]));
    return ids.map((id) => (byId.has(id) ? (byId.get(id) ?? null) : "gone"));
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
      FROM audit_log WHERE organization_id = ${orgId} AND action = ${UNLINKED_ACTION}
      ORDER BY resource_id`;
  }

  /** Runs 0074 as the owner, in a transaction like the migration runner. */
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
    // Applies 0074 to an empty database too.
    await runMigrations(db.ownerConnectionString);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
    migration = fs.readFileSync(MIGRATION_PATH, "utf-8");
  }, 60000);

  beforeEach(revertTo0072);

  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it("keeps one record linked per user and unlinks the rest without deleting", async () => {
    const orgA = await createOrg("dup-a");
    const orgB = await createOrg("dup-b");

    // No references anywhere: the oldest record stays linked.
    const plain = await createUser();
    const plainOld = await employee(orgA, plain, 30);
    const plainNew = await employee(orgA, plain, 1);
    const plainNewest = await employee(orgA, plain, 0);

    // The newer record is the one other tables refer to: it stays linked.
    const used = await createUser();
    const usedOld = await employee(orgA, used, 30);
    const usedNew = await employee(orgA, used, 1);
    await employment(orgA, usedNew);

    // A terminated record wins over a referenced active one, so access that
    // was withdrawn is not given back.
    const leaver = await createUser();
    const leaverTerminated = await employee(orgA, leaver, 30, "terminated");
    const leaverActive = await employee(orgA, leaver, 1);
    await employment(orgA, leaverActive);

    // Untouched: one record per organization, and records without a user.
    const both = await createUser();
    const bothA = await employee(orgA, both, 5);
    const bothB = await employee(orgB, both, 5);
    const unlinkedA = await employee(orgA, null, 5);
    const unlinkedB = await employee(orgA, null, 5);

    expect(await runMigration()).toBe("");

    expect(await linksOf([plainOld, plainNew, plainNewest])).toEqual([
      plain,
      null,
      null,
    ]);
    expect(await linksOf([usedOld, usedNew])).toEqual([null, used]);
    expect(await linksOf([leaverTerminated, leaverActive])).toEqual([
      leaver,
      null,
    ]);
    expect(await linksOf([bothA, bothB, unlinkedA, unlinkedB])).toEqual([
      both,
      both,
      null,
      null,
    ]);

    // Nothing but the link changed on the unlinked records.
    const kept = await db.adminSql<
      { status: string; phone: string | null; jobs: number }[]
    >`SELECT e.status, e.phone,
             (SELECT count(*)::int FROM employments p WHERE p.employee_id = e.id) AS jobs
      FROM employees e WHERE e.id = ${leaverActive}`;
    expect(kept).toEqual([{ status: "active", phone: "600000000", jobs: 1 }]);

    // One audit row per unlinked record, ids only.
    const expected = [
      [plainNew, plainOld],
      [plainNewest, plainOld],
      [usedOld, usedNew],
      [leaverActive, leaverTerminated],
    ]
      .map(([resourceId, keptEmployeeId]) => ({
        actor: null,
        resourceType: "employee",
        resourceId,
        metadata: { migration: "0074", keptEmployeeId },
      }))
      .sort((x, y) => (x.resourceId! < y.resourceId! ? -1 : 1));
    expect(await auditRows(orgA)).toEqual(expected);
    expect(await auditRows(orgB)).toHaveLength(0);

    // A second run is a no-op.
    expect(await runMigration()).toBe("");
    expect(await linksOf([usedOld, usedNew])).toEqual([null, used]);
    expect(await auditRows(orgA)).toHaveLength(4);
  });

  it("enforces one linked record per organization and user afterwards", async () => {
    const orgA = await createOrg("dup-c");
    const orgB = await createOrg("dup-d");
    const user = await createUser();
    await employee(orgA, user, 1);
    await runMigration();

    await expect(employee(orgA, user, 0)).rejects.toThrow(
      /employees_org_user_uidx/,
    );
    // The same user in another organization, and any number without a user.
    await expect(employee(orgB, user, 0)).resolves.toBeTruthy();
    await expect(employee(orgA, null, 0)).resolves.toBeTruthy();
    await expect(employee(orgA, null, 0)).resolves.toBeTruthy();

    const indexes = await db.adminSql<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE tablename = 'employees' AND indexname LIKE 'employees_org_user%'`;
    expect(indexes.map((i) => i.name)).toEqual(["employees_org_user_uidx"]);

    const [forced] = await db.adminSql<{ forced: boolean }[]>`
      SELECT relforcerowsecurity AS forced FROM pg_class WHERE relname = 'employees'`;
    expect(forced?.forced).toBe(true);
  });
});
