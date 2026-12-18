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

interface Warning {
  kind: string;
  employeeId: string;
  date: string;
  previousDate?: string;
  restMinutes?: number;
  requiredMinutes?: number;
  workedMinutes?: number;
  limitMinutes?: number;
}
interface WarningsBody {
  warnings: Warning[];
  warningCount: number;
}

// TIM-005 (audit findings 8 and 20): roster changes are checked against the
// minimum daily rest and the maximum hours, as non-blocking warnings.
describe("roster working-time warnings", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const templates: Record<string, string> = {};

  const send = (
    who: FixturePerson,
    method: string,
    path: string,
    body: unknown,
    target = app,
  ) =>
    target.request(`/v1/${path}`, {
      method,
      headers: as(who, true),
      body: JSON.stringify(body),
    });

  const assign = (
    who: FixturePerson,
    entries: Array<[employeeId: string, date: string, code: string]>,
    target = app,
  ) =>
    send(
      who,
      "POST",
      "shifts/assignments",
      {
        assignments: entries.map(([employeeId, date, code]) => ({
          employeeId,
          date,
          shiftTemplateId: templates[code],
        })),
      },
      target,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "roster-warn-a");
    b = await seedScopedOrg(db.sql, "roster-warn-b");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.report, b.admin]),
    });
    for (const [code, type, startTime, endTime] of [
      ["N", "night", "22:00", "06:00"],
      ["M", "morning", "06:00", "14:00"],
      ["A", "afternoon", "14:00", "22:00"],
      ["L", "afternoon", "13:00", "21:00"],
      ["E", "morning", "08:00", "16:00"],
    ] as const) {
      const res = await send(a.admin, "POST", "shifts/templates", {
        name: code,
        code,
        type,
        startTime,
        endTime,
        breakMinutes: 0,
      });
      expect(res.status).toBe(201);
      templates[code] = ((await res.json()) as { id: string }).id;
    }
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("warns, without blocking, when a morning shift follows a night shift", async () => {
    const employeeId = a.report.employeeId;
    const res = await assign(a.admin, [
      [employeeId, "2027-02-01", "N"],
      [employeeId, "2027-02-02", "M"],
    ]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as WarningsBody & { count: number };
    expect(body.count).toBe(2);
    expect(body.warnings).toEqual([
      {
        kind: "minimum_rest",
        employeeId,
        date: "2027-02-02",
        previousDate: "2027-02-01",
        restMinutes: 0,
        requiredMinutes: 720,
      },
    ]);
    expect(body.warningCount).toBe(1);
    const saved = await db.sql`
      SELECT 1 FROM shift_assignments
      WHERE employee_id = ${employeeId}
        AND date IN ('2027-02-01', '2027-02-02')`;
    expect(saved).toHaveLength(2);
  });

  it("counts 8 h of rest between a night shift and a 14:00 start", async () => {
    const employeeId = a.report.employeeId;
    // Only the second day changes; the night before is already rostered.
    const res = await assign(a.admin, [[employeeId, "2027-02-02", "A"]]);
    expect(res.status).toBe(200);
    expect(((await res.json()) as WarningsBody).warnings).toEqual([
      expect.objectContaining({ kind: "minimum_rest", restMinutes: 480 }),
    ]);
  });

  it("uses the rest the employee's schedule requires", async () => {
    const employeeId = a.peer.employeeId;
    const schedule = await send(a.admin, "POST", "schedules/assignments", {
      employeeId,
      name: "Reduced rest",
      effectiveFrom: "2027-01-01",
      minimumDailyRestHours: 7,
      rules: [1, 2, 3, 4, 5, 6, 7].map((dayOfWeek) => ({
        dayOfWeek,
        expectedHours: dayOfWeek <= 5 ? 8 : 0,
        breakMinutes: 0,
      })),
    });
    expect(schedule.status).toBe(201);
    // 22:00 to 06:00 is 8 h: short of 12 h, enough for this schedule's 7 h.
    const res = await assign(a.admin, [
      [employeeId, "2027-02-08", "A"],
      [employeeId, "2027-02-09", "M"],
    ]);
    expect(((await res.json()) as WarningsBody).warnings).toEqual([]);
  });

  it("resolves times in the employee's location zone", async () => {
    const employeeId = a.manager.employeeId;
    // 21:00 on 24 October to 08:00 on 25 October 2026 is 12 real hours in
    // Madrid (the clocks go back) but 11 in UTC.
    const pair: Array<[string, string, string]> = [
      [employeeId, "2026-10-24", "L"],
      [employeeId, "2026-10-25", "E"],
    ];
    const madrid = await assign(a.admin, pair);
    expect(((await madrid.json()) as WarningsBody).warnings).toEqual([]);

    const [location] = await db.sql<{ id: string }[]>`
      INSERT INTO locations (organization_id, name, city, timezone)
      VALUES (${a.orgId}, 'UTC site', 'Anywhere', 'UTC') RETURNING id`;
    await db.sql`UPDATE employees SET location_id = ${location!.id} WHERE id = ${employeeId}`;
    const utc = await assign(a.admin, pair);
    expect(((await utc.json()) as WarningsBody).warnings).toEqual([
      expect.objectContaining({ kind: "minimum_rest", restMinutes: 660 }),
    ]);
  });

  it("warns about maximum daily and weekly hours from the configuration", async () => {
    const strict = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin]),
      timeTracking: {
        workingTimeLimits: { maximumDailyHours: 7.5, maximumWeeklyHours: 20 },
      },
    });
    const employeeId = a.admin.employeeId;
    const res = await assign(
      a.admin,
      ["2027-03-01", "2027-03-02", "2027-03-03"].map(
        (date) => [employeeId, date, "E"] as [string, string, string],
      ),
      strict,
    );
    const { warnings } = (await res.json()) as WarningsBody;
    expect(warnings.map((w) => [w.kind, w.date])).toEqual([
      ["maximum_daily_hours", "2027-03-01"],
      ["maximum_weekly_hours", "2027-03-01"],
      ["maximum_daily_hours", "2027-03-02"],
      ["maximum_daily_hours", "2027-03-03"],
    ]);
    expect(warnings[1]).toMatchObject({
      workedMinutes: 1440,
      limitMinutes: 1200,
    });
  });

  it("reports warnings when a roster is generated", async () => {
    const pattern = await send(a.admin, "POST", "shifts/patterns", {
      name: "Afternoon then morning",
      cycleDays: 2,
      steps: [
        { stepOrder: 0, shiftTemplateId: templates["A"], isRest: false },
        { stepOrder: 1, shiftTemplateId: templates["M"], isRest: false },
      ],
    });
    expect(pattern.status).toBe(201);
    const res = await send(a.admin, "POST", "shifts/generate-roster", {
      patternId: ((await pattern.json()) as { id: string }).id,
      anchorDate: "2027-04-05",
      startDate: "2027-04-05",
      endDate: "2027-04-08",
      employeeIds: [a.report.employeeId],
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as WarningsBody & { count: number };
    expect(body.count).toBe(4);
    expect(
      body.warnings
        .filter((w) => w.kind === "minimum_rest")
        .map((w) => [w.date, w.restMinutes]),
    ).toEqual([
      ["2027-04-06", 480],
      ["2027-04-08", 480],
    ]);
  });

  it("reports warnings when a swap is approved", async () => {
    // The report works a night and has the next day off; the swap gives
    // them the peer's morning, which starts as the night ends.
    const res = await assign(a.admin, [
      [a.report.employeeId, "2027-05-03", "N"],
      [a.report.employeeId, "2027-05-04", "OFF"],
      [a.peer.employeeId, "2027-05-04", "M"],
    ]);
    expect(((await res.json()) as WarningsBody).warnings).toEqual([]);
    const swap = await send(a.report, "POST", "shifts/swaps", {
      targetEmployeeId: a.peer.employeeId,
      requesterDate: "2027-05-04",
      targetDate: "2027-05-04",
    });
    expect(swap.status).toBe(201);
    const { id } = (await swap.json()) as { id: string };
    const decided = await send(a.admin, "PATCH", `shifts/swaps/${id}`, {
      status: "approved",
    });
    expect(decided.status).toBe(200);
    const body = (await decided.json()) as WarningsBody & { status: string };
    expect(body.status).toBe("approved");
    expect(body.warnings).toEqual([
      expect.objectContaining({
        kind: "minimum_rest",
        employeeId: a.report.employeeId,
        date: "2027-05-04",
        restMinutes: 0,
      }),
    ]);
  });

  it("checks nothing and leaks nothing across tenants or for employees", async () => {
    const pair: Array<[string, string, string]> = [
      [a.report.employeeId, "2027-06-01", "N"],
      [a.report.employeeId, "2027-06-02", "M"],
    ];
    const employee = await assign(a.report, pair);
    expect(employee.status).toBe(403);
    const foreign = await assign(b.admin, pair);
    expect([403, 404]).toContain(foreign.status);
    expect(await foreign.text()).not.toContain("minimum_rest");
    const saved = await db.sql`
      SELECT 1 FROM shift_assignments
      WHERE employee_id = ${a.report.employeeId} AND date >= '2027-06-01'`;
    expect(saved).toHaveLength(0);
  });
});
