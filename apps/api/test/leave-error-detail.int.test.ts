import {
  afterAll,
  afterEach,
  beforeAll,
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
import type { ProblemDetails } from "@librehr/contracts";
import { AuditRepository, LeaveRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// AGENTS.md section 4: never leak internal error text to clients. Leave
// request create (LEA-001) and cancel (LEA-006) used to return err.message.
describe("leave request errors return fixed details", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let leaveTypeId: string;
  const leave = new LeaveRepository();

  const requestLeave = (
    who: FixturePerson,
    startDate: string,
    endDate: string,
  ) =>
    app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({ leaveTypeId, startDate, endDate }),
    });

  const cancel = (who: FixturePerson, id: string) =>
    app.request(`/v1/leave/requests/${id}/cancel`, {
      method: "POST",
      headers: as(who, true),
    });

  async function createRequest(date: string): Promise<string> {
    const res = await requestLeave(a.report, date, date);
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function statusOf(id: string): Promise<string | undefined> {
    return withTenant(db.sql, { organizationId: a.orgId }, async (tx) => {
      return (await leave.getLeaveRequestById(tx, id))?.status;
    });
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-error-detail");
    leaveTypeId = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (await leave.createLeaveType(tx, { name: "Vacation", code: "vac" })).id,
    );
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.manager, a.report]),
    });
  }, 60000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (db) await db.close();
  });

  it("answers inverted dates with a fixed detail that echoes nothing", async () => {
    const res = await requestLeave(a.report, "2027-03-10", "2027-03-01");
    expect(res.status).toBe(400);
    const body = (await res.json()) as ProblemDetails;
    expect(body.code).toBe("INVALID_DATES");
    expect(body.detail).toBe("Invalid date range");
  });

  it("answers an impossible calendar date with the same fixed detail", async () => {
    const res = await requestLeave(a.report, "2027-02-30", "2027-03-02");
    expect(res.status).toBe(400);
    const body = (await res.json()) as ProblemDetails;
    expect(body.code).toBe("INVALID_DATES");
    expect(body.detail).toBe("Invalid date range");
  });

  it("answers cancelling an already cancelled request with 409 and fixed text", async () => {
    const id = await createRequest("2027-04-06");
    expect((await cancel(a.report, id)).status).toBe(200);

    const again = await cancel(a.report, id);
    expect(again.status).toBe(409);
    expect(again.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    const body = (await again.json()) as ProblemDetails;
    expect(body.code).toBe("INVALID_REQUEST_STATE");
    expect(body.detail).toBe("This request can no longer be cancelled");
    expect(body.detail).not.toBe(
      "Request cannot be cancelled in current status",
    );
  });

  it("answers cancelling a rejected request with 409 and leaves it rejected", async () => {
    const id = await createRequest("2027-04-07");
    const decided = await app.request(`/v1/leave/requests/${id}/decide`, {
      method: "POST",
      headers: as(a.manager, true),
      body: JSON.stringify({ decision: "reject", reason: "Busy week" }),
    });
    expect(decided.status, await decided.clone().text()).toBe(200);

    const res = await cancel(a.report, id);
    expect(res.status).toBe(409);
    expect(((await res.json()) as ProblemDetails).code).toBe(
      "INVALID_REQUEST_STATE",
    );
    expect(await statusOf(id)).toBe("rejected");
  });

  it("lets an unexpected failure during cancel reach the 500 handler without its message", async () => {
    const id = await createRequest("2027-04-08");
    const secret = 'duplicate key value violates "leave_secret_idx"';
    vi.spyOn(AuditRepository.prototype, "log").mockRejectedValueOnce(
      new Error(secret),
    );

    const res = await cancel(a.report, id);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain("leave_secret_idx");
    // The transaction rolled back: the request was not cancelled.
    expect(await statusOf(id)).toBe("pending");
  });
});
