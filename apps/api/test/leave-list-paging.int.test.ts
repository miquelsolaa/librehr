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

// LEA-004: GET /leave/requests never returns the whole table. It is paged
// (100 by default and at most) and its year filter is a date range.
describe("GET /v1/leave/requests paging and year filter", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let leaveTypeId = "";

  const list = async (who: FixturePerson, query = "") => {
    const res = await app.request(`/v1/leave/requests${query}`, {
      headers: as(who),
    });
    return {
      status: res.status,
      body: (await res.json()) as { startDate: string; code?: string }[],
    };
  };
  const dates = async (who: FixturePerson, query = "") =>
    (await list(who, query)).body.map((r) => r.startDate);

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-list-a");
    b = await seedScopedOrg(db.sql, "leave-list-b");
    const leave = new LeaveRepository();
    leaveTypeId = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) => {
        const type = await leave.createLeaveType(tx, {
          name: "Vacation",
          code: "VAC",
        });
        for (const day of [
          "2030-12-31",
          "2031-01-01",
          "2031-06-10",
          "2031-12-31",
          "2032-01-01",
        ]) {
          await leave.createLeaveRequest(tx, {
            employeeId: a.report.employeeId,
            leaveTypeId: type.id,
            startDate: day,
            endDate: day,
            workingDays: 1,
          });
        }
        return type.id;
      },
    );
    // 120 requests of the peer, one per day from 1 March 2033.
    await db.sql`
      INSERT INTO leave_requests (organization_id, employee_id, leave_type_id,
                                  start_date, end_date, working_days)
      SELECT ${a.orgId}, ${a.peer.employeeId}, ${leaveTypeId},
             DATE '2033-03-01' + n, DATE '2033-03-01' + n, 1
      FROM generate_series(0, 119) AS n
    `;
    await withTenant(db.sql, { organizationId: b.orgId }, async (tx) => {
      const type = await leave.createLeaveType(tx, {
        name: "Vacation",
        code: "VAC",
      });
      await leave.createLeaveRequest(tx, {
        employeeId: b.report.employeeId,
        leaveTypeId: type.id,
        startDate: "2031-06-10",
        endDate: "2031-06-10",
        workingDays: 1,
      });
    });
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.report,
        a.peer,
        a.auditor,
        b.admin,
      ]),
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("requires authentication", async () => {
    expect((await app.request("/v1/leave/requests")).status).toBe(401);
  });

  it("filters a year by start date, both ends of the year included", async () => {
    expect(await dates(a.report, "?year=2031")).toEqual([
      "2031-12-31",
      "2031-06-10",
      "2031-01-01",
    ]);
    expect(await dates(a.report, "?year=2030")).toEqual(["2030-12-31"]);
    expect(await dates(a.report, "?year=2029")).toEqual([]);
  });

  it("returns pages newest first without gaps or repeats", async () => {
    const first = await dates(a.report, "?pageSize=2");
    const second = await dates(a.report, "?pageSize=2&page=2");
    const third = await dates(a.report, "?pageSize=2&page=3");
    expect([...first, ...second, ...third]).toEqual([
      "2032-01-01",
      "2031-12-31",
      "2031-06-10",
      "2031-01-01",
      "2030-12-31",
    ]);
    expect(await dates(a.report, "?pageSize=2&page=4")).toEqual([]);
  });

  it("returns at most 100 requests when no page size is given", async () => {
    const page = await dates(a.peer);
    expect(page).toHaveLength(100);
    expect(page[0]).toBe("2033-06-28");
    expect(await dates(a.peer, "?page=2")).toHaveLength(20);
  });

  it("caps an organization-wide list the same way", async () => {
    expect((await list(a.admin)).body).toHaveLength(100);
  });

  it.each(["?pageSize=101", "?pageSize=0", "?page=0", "?year=20x1"])(
    "rejects %s with 400",
    async (query) => {
      expect((await list(a.report, query)).status).toBe(400);
    },
  );

  it("gives the auditor an empty list, never other people's requests", async () => {
    expect(await dates(a.auditor)).toEqual([]);
  });

  it("never pages into another tenant's requests", async () => {
    expect(await dates(b.admin, "?year=2031")).toEqual(["2031-06-10"]);
    expect(await dates(b.admin, "?pageSize=1&page=2")).toEqual([]);
  });
});
