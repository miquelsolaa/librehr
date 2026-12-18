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

// LEA-004 ("flag per policy"): approving a request that no longer fits a
// balance that may not go negative is refused with the shortfall, unless
// the approver confirms it. The confirmation is audited without free text.
describe("approving a request that overdraws the balance (LEA-004)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let strictType = "";
  const leave = new LeaveRepository();

  const decide = (
    who: FixturePerson | null,
    id: string,
    body: Record<string, unknown>,
  ) =>
    app.request(`/v1/leave/requests/${id}/decide`, {
      method: "POST",
      headers: who ? as(who, true) : { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  /** A 5-day pending request against a 2-day balance. */
  async function seedOverdraw(startDate: string, endDate: string) {
    return withTenant(db.sql, { organizationId: a.orgId }, async (tx) => {
      await leave.appendLedgerEntry(tx, {
        employeeId: a.report.employeeId,
        leaveTypeId: strictType,
        entryType: "adjustment",
        amount: 2,
        effectiveDate: "2027-01-01",
      });
      const request = await leave.createLeaveRequest(tx, {
        employeeId: a.report.employeeId,
        leaveTypeId: strictType,
        startDate,
        endDate,
        workingDays: 5,
      });
      return request.id;
    });
  }

  const statusOf = (id: string) =>
    withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) => (await leave.getLeaveRequestById(tx, id))?.status,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-overdraw-a");
    b = await seedScopedOrg(db.sql, "leave-overdraw-b");
    strictType = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) => {
        const type = await leave.createLeaveType(tx, {
          name: "Vacation",
          code: "VAC",
        });
        const policy = await leave.createLeavePolicy(tx, {
          leaveTypeId: type.id,
          name: "Strict",
          annualAllowanceDays: 22,
          accrualMethod: "upfront",
          allowNegativeBalance: false,
        });
        await tx`
          INSERT INTO leave_policy_assignments (leave_policy_id, employee_id, effective_from)
          VALUES (${policy.id}, ${a.report.employeeId}, '2020-01-01')
        `;
        return type.id;
      },
    );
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

  it("refuses with the shortfall, then approves once the approver confirms", async () => {
    const id = await seedOverdraw("2027-05-03", "2027-05-07");

    const refused = await decide(a.manager, id, { decision: "approve" });
    expect(refused.status).toBe(409);
    const problem = (await refused.json()) as Record<string, unknown>;
    expect(problem["code"]).toBe("INSUFFICIENT_BALANCE");
    expect(problem["shortfallDays"]).toBe(3);
    expect(await statusOf(id)).toBe("pending");

    const confirmed = await decide(a.manager, id, {
      decision: "approve",
      acknowledgeInsufficientBalance: true,
    });
    expect(confirmed.status).toBe(200);
    expect(await statusOf(id)).toBe("approved");

    // The usage is booked in full: the balance goes 3 days below zero.
    const usage = await db.sql<{ amount: string }[]>`
      SELECT amount::text FROM leave_ledger
      WHERE source_ref = ${id} AND entry_type = 'usage'
    `;
    expect(usage).toEqual([{ amount: "-5.00" }]);

    const audit = await db.sql<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_log
      WHERE resource_id = ${id} AND action = 'leave.request.approve'
    `;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({
      balanceOverdrawAcknowledged: true,
      shortfallDays: 3,
    });
  });

  it("does not record an override when the request fits", async () => {
    const id = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) => {
        await leave.appendLedgerEntry(tx, {
          employeeId: a.report.employeeId,
          leaveTypeId: strictType,
          entryType: "adjustment",
          amount: 10,
          effectiveDate: "2027-01-01",
        });
        return (
          await leave.createLeaveRequest(tx, {
            employeeId: a.report.employeeId,
            leaveTypeId: strictType,
            startDate: "2027-06-07",
            endDate: "2027-06-07",
            workingDays: 1,
          })
        ).id;
      },
    );
    const res = await decide(a.manager, id, {
      decision: "approve",
      acknowledgeInsufficientBalance: true,
    });
    expect(res.status).toBe(200);
    const audit = await db.sql<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_log
      WHERE resource_id = ${id} AND action = 'leave.request.approve'
    `;
    expect(audit[0]!.metadata).not.toHaveProperty(
      "balanceOverdrawAcknowledged",
    );
  });

  it("rejects bad input, anonymous callers, non-approvers and other tenants", async () => {
    const id = await seedOverdraw("2027-09-06", "2027-09-10");
    const confirm = {
      decision: "approve",
      acknowledgeInsufficientBalance: true,
    };

    const invalid = await decide(a.manager, id, {
      decision: "approve",
      acknowledgeInsufficientBalance: "yes",
    });
    expect(invalid.status).toBe(400);
    expect((await decide(null, id, confirm)).status).toBe(401);
    expect((await decide(a.peer, id, confirm)).status).toBe(403);
    expect((await decide(b.admin, id, confirm)).status).toBe(404);
    expect(await statusOf(id)).toBe("pending");
  });
});
