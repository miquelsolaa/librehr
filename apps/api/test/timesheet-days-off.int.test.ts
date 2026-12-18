import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { TimeRepository, withTenant } from "@librehr/db";
import type {
  OfficialExportResponse,
  PeriodTimesheetResponse,
} from "@librehr/contracts";
import { createApp } from "../src/app.js";
import {
  createTimeChainSigner,
  resolveTimeChainKey,
} from "../src/lib/time-chain.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// TIM-004/TIM-006 (audit finding 19): a holiday of the employee's location
// calendar and approved leave are not owed time, so the timesheet, the
// month-close snapshot and the official export all expect 0 on them (half
// on a half day). TIM-005: short rest between clocked workdays and a
// clock-out that closed no session are flagged as timesheet anomalies.
const WEEK = "startDate=2026-11-02&endDate=2026-11-09";

describe("timesheet days off and anomalies (TIM-004, TIM-005, TIM-006)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;

  const get = (path: string, person?: FixturePerson) =>
    app.request(path, person ? { headers: as(person) } : {});
  const timesheet = async (range: string, person: FixturePerson) => {
    const res = await get(`/v1/time/timesheet?${range}`, person);
    expect(res.status).toBe(200);
    return (await res.json()) as PeriodTimesheetResponse;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "tdo-a");
    b = await seedScopedOrg(db.sql, "tdo-b");
    await db.sql`UPDATE organizations SET timezone = 'Europe/Madrid' WHERE id = ${a.orgId}`;
    app = createApp({
      sql: await db.appSql(),
      rateLimitStore: isolatedRateLimitStore(await db.appSql()),
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, b.admin]),
      timeExport: { rateLimit: { windowMs: 60_000, max: 1000 } },
    });
    const assigned = await app.request("/v1/schedules/assignments", {
      method: "POST",
      headers: as(a.admin, true),
      body: JSON.stringify({
        employeeId: a.report.employeeId,
        name: "Office",
        effectiveFrom: "2026-01-01",
        minimumDailyRestHours: 12,
        rules: Array.from({ length: 7 }, (_, i) => ({
          dayOfWeek: i + 1,
          expectedHours: i < 5 ? 8 : 0,
          breakMinutes: 0,
        })),
      }),
    });
    expect(assigned.status).toBe(201);

    const sign = createTimeChainSigner(resolveTimeChainKey(undefined));
    await withTenant(
      db.sql,
      { organizationId: a.orgId, userId: a.admin.id },
      async (tx) => {
        const [location] = await tx<{ id: string }[]>`
          INSERT INTO locations (name, city) VALUES ('HQ', 'Girona') RETURNING id`;
        const [calendar] = await tx<{ id: string }[]>`
          INSERT INTO holiday_calendars (location_id, year)
          VALUES (${location!.id}, 2026) RETURNING id`;
        await tx`INSERT INTO holidays (calendar_id, date, name)
                 VALUES (${calendar!.id}, '2026-11-04', 'Local holiday')`;
        await tx`UPDATE employees SET location_id = ${location!.id}
                 WHERE id = ${a.report.employeeId}`;
        const [vacation] = await tx<{ id: string }[]>`
          INSERT INTO leave_types (name, code) VALUES ('Vacation', 'vacation') RETURNING id`;
        // Thursday off, Friday a half day; a pending request owes nothing less.
        await tx`INSERT INTO leave_requests
                   (employee_id, leave_type_id, start_date, end_date, half_day_end, working_days, status)
                 VALUES (${a.report.employeeId}, ${vacation!.id}, '2026-11-05', '2026-11-06', true, 1.5, 'approved'),
                        (${a.report.employeeId}, ${vacation!.id}, '2026-11-09', '2026-11-09', false, 1, 'pending')`;

        const repo = new TimeRepository();
        const punch = (eventType: "clock_in" | "clock_out", at: string) =>
          repo.appendEvent(tx, sign, {
            organizationId: a.orgId,
            employeeId: a.report.employeeId,
            eventType,
            occurredAt: new Date(at),
            source: "web",
            actorId: a.report.id,
          });
        // Monday 14:00-22:00, Tuesday 06:00-14:00 Madrid: 8 h of rest.
        await punch("clock_in", "2026-11-02T13:00:00Z");
        await punch("clock_out", "2026-11-02T21:00:00Z");
        await punch("clock_in", "2026-11-03T05:00:00Z");
        await punch("clock_out", "2026-11-03T13:00:00Z");
        // A clock-out with no session to close, on Monday the 9th.
        await punch("clock_out", "2026-11-09T16:00:00Z");
      },
    );
  }, 90000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("expects nothing on a location holiday or leave, half on a half day", async () => {
    const body = await timesheet(WEEK, a.report);
    expect(body.days.map((day) => [day.date, day.expectedHours])).toEqual([
      ["2026-11-02", 8],
      ["2026-11-03", 8],
      ["2026-11-04", 0],
      ["2026-11-05", 0],
      ["2026-11-06", 4],
      ["2026-11-07", 0],
      ["2026-11-08", 0],
      ["2026-11-09", 8],
    ]);
    expect(body.totalExpectedHours).toBe(28);
    expect(body.totalOvertimeMinutes).toBe(960 - 28 * 60);
  });

  it("flags short rest and a clock-out that closed no session", async () => {
    const byDate = new Map(
      (await timesheet(WEEK, a.report)).days.map((day) => [day.date, day]),
    );
    expect(byDate.get("2026-11-02")).toMatchObject({
      hasAnomaly: false,
      anomalies: [],
    });
    expect(byDate.get("2026-11-03")).toMatchObject({
      hasAnomaly: true,
      anomalies: ["insufficient_rest"],
    });
    expect(byDate.get("2026-11-09")).toMatchObject({
      hasAnomaly: true,
      anomalies: ["unmatched_clock_out"],
    });
  });

  it("exports the same expected minutes and anomaly flags (TIM-006)", async () => {
    const res = await get(
      `/v1/time/export?${WEEK}&employeeId=${a.report.employeeId}&locale=en`,
      a.manager,
    );
    expect(res.status).toBe(200);
    const doc = (await res.json()) as OfficialExportResponse;
    expect(doc.columns[5]).toBe("Expected (min)");
    expect(doc.columns[7]).toBe("Anomaly");
    const byDate = new Map(doc.rows.map((cells) => [cells[1], cells]));
    expect(byDate.get("2026-11-02")?.[5]).toBe("480");
    expect(byDate.get("2026-11-04")?.[5]).toBe("0");
    expect(byDate.get("2026-11-04")?.[6]).toBe("0");
    expect(byDate.get("2026-11-05")?.[5]).toBe("0");
    expect(byDate.get("2026-11-06")?.[5]).toBe("240");
    expect(byDate.get("2026-11-03")?.[7]).toBe("Yes");
    expect(byDate.get("2026-11-09")?.[7]).toBe("Yes");
    expect(doc.employees[0]?.totalOvertimeMinutes).toBe(960 - 28 * 60);
  });

  it("snapshots the reduced expected hours when the month is closed", async () => {
    const res = await app.request("/v1/time/closures", {
      method: "POST",
      headers: as(a.admin, true),
      body: JSON.stringify({
        month: "2026-11",
        employeeIds: [a.report.employeeId],
      }),
    });
    expect(res.status).toBe(200);
    const body = await timesheet(
      "startDate=2026-11-01&endDate=2026-11-30",
      a.report,
    );
    // 21 weekdays of 8 h, less the holiday, the day off and the half day.
    expect(body.totalExpectedHours).toBe(21 * 8 - 8 - 8 - 4);
    expect(body.closure?.totals).toMatchObject({
      totalExpectedHours: 148,
      totalOvertimeMinutes: 960 - 148 * 60,
    });
  });

  it("requires authentication", async () => {
    expect((await get(`/v1/time/timesheet?${WEEK}`)).status).toBe(401);
  });

  it("does not show another tenant's timesheet", async () => {
    const res = await get(
      `/v1/time/timesheet?${WEEK}&employeeId=${a.report.employeeId}`,
      b.admin,
    );
    expect([403, 404]).toContain(res.status);
  });
});
