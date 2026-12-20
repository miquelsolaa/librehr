import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { LeaveRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// LEA-004: overlap and balance are checked and the request inserted under a
// per-employee lock, so two submissions at once (a double click, two tabs)
// cannot both pass the checks.
describe("concurrent leave requests of one employee", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let leaveTypeId = "";

  const submit = (who: FixturePerson, startDate: string, endDate: string) =>
    app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({ leaveTypeId, startDate, endDate }),
    });

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-create-race");
    leaveTypeId = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (
          await new LeaveRepository().createLeaveType(tx, {
            name: "Unpaid leave",
            code: "UNPAID",
          })
        ).id,
    );
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.report, a.peer]),
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  // Mondays of March 2032; each round races on a different week.
  it.each(["2032-03-01", "2032-03-08", "2032-03-15", "2032-03-22"])(
    "accepts exactly one of two overlapping requests submitted at once (%s)",
    async (monday) => {
      const day = (offset: number) =>
        `${monday.slice(0, 8)}${String(Number(monday.slice(8)) + offset).padStart(2, "0")}`;
      const responses = await Promise.all([
        submit(a.report, day(0), day(2)),
        submit(a.report, day(1), day(3)),
      ]);
      const statuses = responses.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409]);
      const refused = responses.find((r) => r.status === 409);
      expect(((await refused?.json()) as { code: string }).code).toBe(
        "OVERLAPPING_REQUEST",
      );
      const rows = await db.sql`
        SELECT 1 FROM leave_requests
        WHERE employee_id = ${a.report.employeeId}
          AND start_date <= ${day(3)} AND end_date >= ${day(0)}
      `;
      expect(rows).toHaveLength(1);
    },
  );

  it("does not make different employees wait for each other's result", async () => {
    const [mine, theirs] = await Promise.all([
      submit(a.report, "2032-04-05", "2032-04-06"),
      submit(a.peer, "2032-04-05", "2032-04-06"),
    ]);
    expect(mine.status, await mine.clone().text()).toBe(201);
    expect(theirs.status, await theirs.clone().text()).toBe(201);
  });
});
