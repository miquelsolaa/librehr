import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { HolidayRepository, LeaveRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// LEA-003 / LEA-004: working days exclude the holidays of the employee's
// location in every year the request touches, not only the start year.
describe("leave requests across a year boundary", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let leaveTypeId = "";

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-year-boundary");
    const [loc] = await db.sql<{ id: string }[]>`
      INSERT INTO locations (organization_id, name, city, region, timezone)
      VALUES (${a.orgId}, 'Barcelona', 'Barcelona', 'CT', 'Europe/Madrid')
      RETURNING id
    `;
    if (!loc) throw new Error("Missing location fixture");
    await db.sql`UPDATE employees SET location_id = ${loc.id} WHERE id = ${a.report.employeeId}`;
    leaveTypeId = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) => {
        const holidays = new HolidayRepository();
        const add = async (date: string, name: string) =>
          holidays.createHoliday(tx, {
            calendarId: await holidays.ensureCalendarForLocation(
              tx,
              loc.id,
              Number(date.slice(0, 4)),
            ),
            date,
            name,
          });
        await add("2030-12-25", "Christmas Day");
        await add("2031-01-01", "New Year's Day");
        await add("2031-01-06", "Epiphany");
        return (
          await new LeaveRepository().createLeaveType(tx, {
            name: "Unpaid leave",
            code: "UNPAID",
          })
        ).id;
      },
    );
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.report]),
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("does not count 1 and 6 January as working days of a December to January request", async () => {
    // Mon 30 Dec 2030 to Tue 7 Jan 2031: seven weekdays, two of them
    // holidays of the following year (Wed 1 Jan and Mon 6 Jan).
    const res = await app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(a.report, true),
      body: JSON.stringify({
        leaveTypeId,
        startDate: "2030-12-30",
        endDate: "2031-01-07",
      }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    expect(((await res.json()) as { workingDays: number }).workingDays).toBe(5);
  });

  it("still excludes the holidays of the start year", async () => {
    // Mon 23 to Fri 27 Dec 2030, Christmas Day on Wednesday.
    const res = await app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(a.report, true),
      body: JSON.stringify({
        leaveTypeId,
        startDate: "2030-12-23",
        endDate: "2030-12-27",
      }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    expect(((await res.json()) as { workingDays: number }).workingDays).toBe(4);
  });

  it("refuses a request spanning more than ten calendar years", async () => {
    const res = await app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(a.report, true),
      body: JSON.stringify({
        leaveTypeId,
        startDate: "2032-01-01",
        endDate: "2043-01-01",
      }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("INVALID_DATES");
  });
});
