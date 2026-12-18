import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// TIM-004/TIM-005 (audit finding 10): a schedule can be changed from a date.
// The open-ended assignment is closed the day before; past assignments and
// closed months are never rewritten.
describe("work schedule replacement", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;

  const week = (hours: number, friday = hours) =>
    [1, 2, 3, 4, 5, 6, 7].map((dayOfWeek) => ({
      dayOfWeek,
      expectedHours: dayOfWeek === 5 ? friday : dayOfWeek <= 5 ? hours : 0,
      breakMinutes: 0,
    }));

  const assign = (
    who: FixturePerson | null,
    employeeId: string,
    effectiveFrom: string,
    hours = 8,
  ) =>
    app.request("/v1/schedules/assignments", {
      method: "POST",
      headers: who ? as(who, true) : { "Content-Type": "application/json" },
      body: JSON.stringify({
        employeeId,
        name: `From ${effectiveFrom}`,
        effectiveFrom,
        minimumDailyRestHours: 12,
        rules: week(hours),
      }),
    });

  const assignmentsOf = (employeeId: string) =>
    db.sql<{ id: string; from: string; to: string | null }[]>`
      SELECT id, effective_from::text AS from, effective_to::text AS to
      FROM employee_schedules WHERE employee_id = ${employeeId}
      ORDER BY effective_from`;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "schedule-replace-a");
    b = await seedScopedOrg(db.sql, "schedule-replace-b");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, b.admin]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("closes the open-ended schedule the day before the new one starts", async () => {
    const employeeId = a.report.employeeId;
    const first = await assign(a.admin, employeeId, "2027-01-01", 8);
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ previousEffectiveTo: null });

    const second = await assign(a.admin, employeeId, "2027-03-01", 6);
    expect(second.status).toBe(201);
    const body = (await second.json()) as {
      id: string;
      previousEffectiveTo: string | null;
    };
    expect(body.previousEffectiveTo).toBe("2027-02-28");

    const rows = await assignmentsOf(employeeId);
    expect(rows.map(({ from, to }) => ({ from, to }))).toEqual([
      { from: "2027-01-01", to: "2027-02-28" },
      { from: "2027-03-01", to: null },
    ]);
    const audit = await db.sql<{ action: string; resource: string }[]>`
      SELECT action, resource_id::text AS resource FROM audit_log
      WHERE organization_id = ${a.orgId}
        AND action IN ('schedule.assign', 'schedule.assignment.close')
      ORDER BY created_at, action`;
    expect(audit).toEqual(
      expect.arrayContaining([
        { action: "schedule.assignment.close", resource: rows[0]?.id },
        { action: "schedule.assign", resource: body.id },
      ]),
    );

    // The timesheet follows each schedule on its own days: Friday 26
    // February under the first (8 h), Monday 1 March under the second (6 h).
    const sheet = await app.request(
      `/v1/time/timesheet?employeeId=${employeeId}&startDate=2027-02-26&endDate=2027-03-01`,
      { headers: as(a.admin) },
    );
    expect(sheet.status).toBe(200);
    expect(await sheet.json()).toMatchObject({ totalExpectedHours: 14 });
  });

  it("refuses a start inside a closed schedule or before the latest start", async () => {
    const employeeId = a.report.employeeId;
    const before = await assignmentsOf(employeeId);
    for (const effectiveFrom of ["2027-02-15", "2027-03-01", "2026-06-01"]) {
      const res = await assign(a.admin, employeeId, effectiveFrom);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "SCHEDULE_OVERLAP" });
    }
    expect(await assignmentsOf(employeeId)).toEqual(before);
  });

  it("refuses a start inside a month already closed for the employee", async () => {
    const employeeId = a.peer.employeeId;
    expect((await assign(a.admin, employeeId, "2026-01-01")).status).toBe(201);
    await db.sql`
      INSERT INTO timesheet_closures
        (organization_id, employee_id, period_start, period_end, action,
         totals, time_zone, actor_id)
      VALUES (${a.orgId}, ${employeeId}, '2026-06-01', '2026-06-30', 'close',
        ${db.sql.json({ totalExpectedHours: 0 })}, 'Europe/Madrid', ${a.admin.id})`;

    const closed = await assign(a.admin, employeeId, "2026-06-15");
    expect(closed.status).toBe(409);
    expect(await closed.json()).toMatchObject({
      code: "SCHEDULE_PERIOD_CLOSED",
    });
    expect((await assignmentsOf(employeeId))[0]?.to).toBeNull();

    const after = await assign(a.admin, employeeId, "2026-07-01");
    expect(after.status).toBe(201);
    expect(await after.json()).toMatchObject({
      previousEffectiveTo: "2026-06-30",
    });
  });

  it("requires authentication, an administrator and a valid body", async () => {
    const employeeId = a.report.employeeId;
    expect((await assign(null, employeeId, "2027-06-01")).status).toBe(401);
    expect((await assign(a.manager, employeeId, "2027-06-01")).status).toBe(
      403,
    );
    expect((await assign(a.report, employeeId, "2027-06-01")).status).toBe(403);
    const invalid = await app.request("/v1/schedules/assignments", {
      method: "POST",
      headers: as(a.admin, true),
      body: JSON.stringify({ employeeId, effectiveFrom: "2027-06-31" }),
    });
    expect(invalid.status).toBe(400);
    expect((await assignmentsOf(employeeId)).at(-1)?.to).toBeNull();
  });

  it("never closes another organization's schedule", async () => {
    const employeeId = a.report.employeeId;
    const before = await assignmentsOf(employeeId);
    const res = await assign(b.admin, employeeId, "2027-09-01");
    expect(res.status).toBe(404);
    expect(await assignmentsOf(employeeId)).toEqual(before);
  });
});
