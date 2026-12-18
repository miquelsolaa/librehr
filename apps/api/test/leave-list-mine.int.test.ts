import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import type { ProblemDetails } from "@librehr/contracts";
import { LeaveRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// LEA-003 (audit finding 9): "My leave requests" lists only the caller's
// own requests, whatever their role. GET /leave/requests?mine=true is that
// filter; without it an admin sees the organization and a manager their
// reports, as before.
describe("GET /v1/leave/requests?mine=true", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;

  const list = (who: FixturePerson | null, query: string) =>
    app.request(`/v1/leave/requests${query}`, {
      headers: who ? as(who) : {},
    });

  const owners = async (who: FixturePerson, query: string) => {
    const res = await list(who, query);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { employeeId: string }[];
    return [...new Set(body.map((r) => r.employeeId))].sort();
  };

  async function seedRequests(
    org: ScopedOrgFixture,
    people: FixturePerson[],
  ): Promise<void> {
    const leave = new LeaveRepository();
    await withTenant(db.sql, { organizationId: org.orgId }, async (tx) => {
      const type = await leave.createLeaveType(tx, {
        name: "Vacation",
        code: "VAC",
      });
      for (const person of people) {
        await leave.createLeaveRequest(tx, {
          employeeId: person.employeeId,
          leaveTypeId: type.id,
          startDate: "2031-03-03",
          endDate: "2031-03-03",
          workingDays: 1,
        });
      }
    });
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-mine-a");
    b = await seedScopedOrg(db.sql, "leave-mine-b");
    await seedRequests(a, [a.admin, a.manager, a.report, a.peer]);
    await seedRequests(b, [b.admin]);
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        b.admin,
      ]),
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("lists only an admin's own requests", async () => {
    expect(await owners(a.admin, "")).toHaveLength(4);
    expect(await owners(a.admin, "?mine=true")).toEqual([a.admin.employeeId]);
  });

  it("lists only a manager's own requests, not their reports'", async () => {
    expect(await owners(a.manager, "")).toEqual(
      [a.manager.employeeId, a.report.employeeId].sort(),
    );
    expect(await owners(a.manager, "?mine=true")).toEqual([
      a.manager.employeeId,
    ]);
  });

  it("ignores an employeeId filter alongside mine", async () => {
    expect(
      await owners(a.admin, `?mine=true&employeeId=${a.peer.employeeId}`),
    ).toEqual([a.admin.employeeId]);
  });

  it("lists an employee's own requests as before", async () => {
    expect(await owners(a.report, "?mine=true")).toEqual([a.report.employeeId]);
  });

  it("never lists another tenant's requests", async () => {
    expect(await owners(b.admin, "?mine=true")).toEqual([b.admin.employeeId]);
  });

  it("refuses a value other than true or false", async () => {
    const res = await list(a.admin, "?mine=yes");
    expect(res.status).toBe(400);
    expect(((await res.json()) as ProblemDetails).code).toBe(
      "VALIDATION_ERROR",
    );
  });

  it("requires authentication", async () => {
    expect((await list(null, "?mine=true")).status).toBe(401);
  });
});
