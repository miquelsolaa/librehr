import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  seedScopedOrg,
  type RoleSeparatedDatabase,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant } from "../src/with-tenant.js";
import { ShiftRepository } from "../src/repositories/shift.repository.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_0073 = fs.readFileSync(
  path.resolve(__dirname, "../migrations/0073_shift_assignments_unique.sql"),
  "utf-8",
);

// TIM-004 / TIM-005: one roster entry per organization, employee and date,
// enforced by the unique index of migration 0073.
describe("ShiftRepository.assignShifts (0073)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const repo = new ShiftRepository();

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for assignShifts");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
    a = await seedScopedOrg(db.adminSql, "roster-a");
    b = await seedScopedOrg(db.adminSql, "roster-b");
  }, 60000);

  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  const rowsFor = (org: ScopedOrgFixture, employeeId: string, date: string) =>
    withTenant(
      db.appSql,
      { organizationId: org.orgId },
      (tx) => tx<{ id: string; status: string; notes: string | null }[]>`
        SELECT id, status, notes FROM shift_assignments
        WHERE employee_id = ${employeeId} AND date = ${date}::date`,
    );

  const assign = (
    org: ScopedOrgFixture,
    assignments: Parameters<ShiftRepository["assignShifts"]>[1],
  ) =>
    withTenant(db.appSql, { organizationId: org.orgId }, (tx) =>
      repo.assignShifts(tx, assignments),
    );

  it("replaces the entry of a day instead of adding a second one", async () => {
    const employeeId = a.report.employeeId;
    await assign(a, [{ employeeId, date: "2026-06-01", notes: "first" }]);
    const [first] = await rowsFor(a, employeeId, "2026-06-01");
    await assign(a, [
      { employeeId, date: "2026-06-01", status: "confirmed", notes: "second" },
    ]);
    const rows = await rowsFor(a, employeeId, "2026-06-01");
    expect(rows).toEqual([
      { id: first?.id, status: "confirmed", notes: "second" },
    ]);
  });

  it("keeps the last entry when one call repeats an employee and date", async () => {
    const employeeId = a.report.employeeId;
    await assign(a, [
      { employeeId, date: "2026-06-02", notes: "first" },
      { employeeId, date: "2026-06-02", notes: "last" },
    ]);
    const rows = await rowsFor(a, employeeId, "2026-06-02");
    expect(rows.map((r) => r.notes)).toEqual(["last"]);
  });

  it("writes a roster larger than one statement's batch", async () => {
    const dates = Array.from({ length: 1500 }, (_, i) => {
      const d = new Date(Date.UTC(2030, 0, 1 + i));
      return d.toISOString().slice(0, 10);
    });
    await assign(
      a,
      dates.map((date) => ({ employeeId: a.peer.employeeId, date })),
    );
    const [row] = await withTenant(
      db.appSql,
      { organizationId: a.orgId },
      (tx) => tx<{ n: number }[]>`
        SELECT count(*)::int AS n FROM shift_assignments
        WHERE employee_id = ${a.peer.employeeId} AND date >= '2030-01-01'`,
    );
    expect(row?.n).toBe(1500);
  });

  it("leaves a single entry under concurrent writers", async () => {
    const employeeId = a.report.employeeId;
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        assign(a, [
          { employeeId, date: "2026-06-03", notes: `writer ${i}` },
          { employeeId: a.peer.employeeId, date: "2026-06-03" },
        ]),
      ),
    );
    expect(await rowsFor(a, employeeId, "2026-06-03")).toHaveLength(1);
    expect(await rowsFor(a, a.peer.employeeId, "2026-06-03")).toHaveLength(1);
  });

  it("dedupes existing entries before creating the index, as the owner role", async () => {
    const employeeId = a.report.employeeId;
    const date = "2026-06-04";
    // Simulate a database from before 0073 that holds duplicates.
    await owner`DROP INDEX shift_assignments_org_emp_date_uidx`;
    const insert = (org: ScopedOrgFixture, id: string, note: string) =>
      withTenant(
        db.appSql,
        { organizationId: org.orgId },
        (tx) => tx<{ id: string }[]>`
          INSERT INTO shift_assignments (employee_id, date, notes, updated_at)
          VALUES (${id}, ${date}::date, ${note},
                  ${note === "newest" ? "2026-06-02T10:00:00Z" : "2026-06-01T10:00:00Z"})
          RETURNING id`,
      );
    await insert(a, employeeId, "older");
    const [newest] = await insert(a, employeeId, "newest");
    await insert(a, employeeId, "oldest");
    // Another employee on the same day and another tenant: both untouched.
    await insert(a, a.manager.employeeId, "other employee");
    await insert(b, b.report.employeeId, "other tenant");
    expect(await rowsFor(a, employeeId, date)).toHaveLength(3);

    // The runner wraps each migration in a transaction; do the same.
    await owner.begin((tx) => tx.unsafe(MIGRATION_0073));

    const kept = await rowsFor(a, employeeId, date);
    expect(kept).toEqual([
      { id: newest?.id, status: "scheduled", notes: "newest" },
    ]);
    expect(await rowsFor(a, a.manager.employeeId, date)).toHaveLength(1);
    expect(await rowsFor(b, b.report.employeeId, date)).toHaveLength(1);

    // The index is back and FORCE ROW LEVEL SECURITY is on again.
    await assign(a, [{ employeeId, date, notes: "after" }]);
    expect((await rowsFor(a, employeeId, date)).map((r) => r.notes)).toEqual([
      "after",
    ]);
    const [rls] = await db.adminSql<{ forced: boolean }[]>`
      SELECT relforcerowsecurity AS forced FROM pg_class
      WHERE relname = 'shift_assignments'`;
    expect(rls?.forced).toBe(true);
  });
});
