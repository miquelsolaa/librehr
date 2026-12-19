import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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

// LEA-004: cancelling an approved request restores the balance. Once the
// leave has started that is a refund of days already taken, so the employee
// can no longer do it alone: only an organization-wide approver who is not
// the requester can.
describe("cancelling leave that has already started", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let leaveTypeId = "";
  const leave = new LeaveRepository();

  const seed = (
    who: FixturePerson,
    startDate: string,
    endDate: string,
    approve: boolean,
  ) =>
    withTenant(db.sql, { organizationId: a.orgId }, async (tx) => {
      const req = await leave.createLeaveRequest(tx, {
        employeeId: who.employeeId,
        leaveTypeId,
        startDate,
        endDate,
        workingDays: 1,
      });
      if (approve)
        await leave.approveLeaveRequest(tx, req.id, a.manager.employeeId);
      return req.id;
    });

  const cancel = (who: FixturePerson, id: string) =>
    app.request(`/v1/leave/requests/${id}/cancel`, {
      method: "POST",
      headers: as(who, true),
    });

  const state = async (id: string) => {
    const [row] = await db.sql<{ status: string; reversals: number }[]>`
      SELECT r.status,
             (SELECT count(*)::int FROM leave_ledger l
               WHERE l.source_ref = r.id::text AND l.entry_type = 'reversal') AS reversals
      FROM leave_requests r WHERE r.id = ${id}
    `;
    return row;
  };

  const expectRefused = async (who: FixturePerson, id: string) => {
    const res = await cancel(who, id);
    expect(res.status, await res.clone().text()).toBe(409);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(((await res.json()) as { code: string }).code).toBe(
      "LEAVE_ALREADY_STARTED",
    );
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "cancel-started");
    await db.sql`UPDATE organizations SET timezone = 'Europe/Madrid' WHERE id = ${a.orgId}`;
    leaveTypeId = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (await leave.createLeaveType(tx, { name: "Vacation", code: "VAC" })).id,
    );
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, a.peer]),
    });
  }, 60000);

  beforeEach(() => {
    // Pins only `Date`, so database and HTTP timers keep running.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-03-10T10:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    if (db) await db.close();
  });

  it("refuses the employee cancelling approved leave already taken, with no reversal", async () => {
    const id = await seed(a.report, "2027-03-01", "2027-03-01", true);
    await expectRefused(a.report, id);
    expect(await state(id)).toEqual({ status: "approved", reversals: 0 });
  });

  it("refuses the employee on the day the leave starts", async () => {
    const id = await seed(a.report, "2027-03-10", "2027-03-12", true);
    await expectRefused(a.report, id);
    expect(await state(id)).toEqual({ status: "approved", reversals: 0 });
  });

  it("uses the business date, not the UTC date, to decide the leave has started", async () => {
    // 23:30 UTC on 9 March is already 10 March in Madrid.
    vi.setSystemTime(new Date("2027-03-09T23:30:00Z"));
    const id = await seed(a.report, "2027-03-10", "2027-03-10", true);
    await expectRefused(a.report, id);
  });

  it("lets the employee withdraw a pending request whose dates have started, refunding nothing", async () => {
    const id = await seed(a.report, "2027-03-02", "2027-03-02", false);
    expect((await cancel(a.report, id)).status).toBe(200);
    expect(await state(id)).toEqual({ status: "cancelled", reversals: 0 });
  });

  it("lets the employee cancel approved leave that starts tomorrow", async () => {
    const id = await seed(a.report, "2027-03-11", "2027-03-11", true);
    expect((await cancel(a.report, id)).status).toBe(200);
    expect(await state(id)).toEqual({ status: "cancelled", reversals: 1 });
  });

  it("lets the employee withdraw a pending request that has not started", async () => {
    const id = await seed(a.report, "2027-03-15", "2027-03-15", false);
    expect((await cancel(a.report, id)).status).toBe(200);
    expect(await state(id)).toEqual({ status: "cancelled", reversals: 0 });
  });

  it("lets an organization-wide approver cancel someone else's started leave", async () => {
    const id = await seed(a.report, "2027-03-03", "2027-03-03", true);
    expect((await cancel(a.admin, id)).status).toBe(200);
    expect(await state(id)).toEqual({ status: "cancelled", reversals: 1 });
  });

  it("refuses an approver cancelling their own started leave", async () => {
    const id = await seed(a.admin, "2027-03-04", "2027-03-04", true);
    await expectRefused(a.admin, id);
    expect(await state(id)).toEqual({ status: "approved", reversals: 0 });
  });

  it("still forbids a manager cancelling a report's started leave", async () => {
    const id = await seed(a.report, "2027-03-05", "2027-03-05", true);
    expect((await cancel(a.manager, id)).status).toBe(403);
    expect(await state(id)).toEqual({ status: "approved", reversals: 0 });
  });

  it("keeps the state conflict for a request that is already cancelled", async () => {
    const id = await seed(a.report, "2027-03-08", "2027-03-08", true);
    expect((await cancel(a.admin, id)).status).toBe(200);
    const again = await cancel(a.report, id);
    expect(again.status).toBe(409);
    expect(((await again.json()) as { code: string }).code).toBe(
      "INVALID_REQUEST_STATE",
    );
  });
});
