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

// LEA-004: insufficient balance is blocked per policy. Pending requests
// reserve their days at submission, approval re-checks the balance, and a
// policy's allowNegativeBalance is honoured in both (audit findings 2, 54).
describe("leave balance reservation and approval re-check (LEA-004)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let strictType = "";
  let lenientType = "";
  const leave = new LeaveRepository();

  async function seedTypeWithPolicy(
    code: string,
    allowNegativeBalance: boolean,
    employeeIds: string[],
  ): Promise<string> {
    return withTenant(db.sql, { organizationId: a.orgId }, async (tx) => {
      const type = await leave.createLeaveType(tx, { name: code, code });
      const policy = await leave.createLeavePolicy(tx, {
        leaveTypeId: type.id,
        name: `${code} policy`,
        annualAllowanceDays: 22,
        accrualMethod: "upfront",
        allowNegativeBalance,
      });
      for (const employeeId of employeeIds) {
        await tx`
          INSERT INTO leave_policy_assignments (leave_policy_id, employee_id, effective_from)
          VALUES (${policy.id}, ${employeeId}, '2020-01-01')
        `;
      }
      return type.id;
    });
  }

  const credit = (employeeId: string, leaveTypeId: string, amount: number) =>
    withTenant(db.sql, { organizationId: a.orgId }, (tx) =>
      leave.appendLedgerEntry(tx, {
        employeeId,
        leaveTypeId,
        entryType: "adjustment",
        amount,
        effectiveDate: "2027-01-01",
      }),
    );

  // A pending request written straight to the table, as one submitted
  // before reservations existed would be.
  const seedPending = (
    employeeId: string,
    leaveTypeId: string,
    startDate: string,
    endDate: string,
    workingDays: number,
  ) =>
    withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (
          await leave.createLeaveRequest(tx, {
            employeeId,
            leaveTypeId,
            startDate,
            endDate,
            workingDays,
          })
        ).id,
    );

  const submit = (
    who: FixturePerson,
    leaveTypeId: string,
    startDate: string,
    endDate: string,
  ) =>
    app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({ leaveTypeId, startDate, endDate }),
    });

  const approve = (who: FixturePerson, id: string) =>
    app.request(`/v1/leave/requests/${id}/decide`, {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({ decision: "approve" }),
    });

  const usageCount = (employeeId: string) =>
    withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (await leave.getLedgerEntries(tx, employeeId)).filter(
          (e) => e.entryType === "usage",
        ).length,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-reserve");
    strictType = await seedTypeWithPolicy("vacation", false, [
      a.report.employeeId,
    ]);
    lenientType = await seedTypeWithPolicy("borrowed", true, [
      a.peer.employeeId,
    ]);
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, a.peer]),
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("blocks a second pending request that would overdraw the balance", async () => {
    await credit(a.report.employeeId, strictType, 3);

    // Mon-Tue 1-2 March 2027: 2 of the 3 days.
    const first = await submit(
      a.report,
      strictType,
      "2027-03-01",
      "2027-03-02",
    );
    expect(first.status).toBe(201);

    // Mon-Tue 8-9 March: only 1 day is left once the first is reserved.
    const second = await submit(
      a.report,
      strictType,
      "2027-03-08",
      "2027-03-09",
    );
    expect(second.status).toBe(400);
    expect(((await second.json()) as ProblemDetails).code).toBe(
      "INSUFFICIENT_BALANCE",
    );

    // The remaining day still fits.
    expect(
      (await submit(a.report, strictType, "2027-03-10", "2027-03-10")).status,
    ).toBe(201);
  });

  it("refuses an approval that would overdraw the balance with a 409", async () => {
    // 6 days in the ledger (3 from the first test, whose requests are
    // still pending, plus 3), and two 4-day requests already pending.
    await credit(a.report.employeeId, strictType, 3);
    const used = await usageCount(a.report.employeeId);
    const r1 = await seedPending(
      a.report.employeeId,
      strictType,
      "2027-04-05",
      "2027-04-08",
      4,
    );
    const r2 = await seedPending(
      a.report.employeeId,
      strictType,
      "2027-04-12",
      "2027-04-15",
      4,
    );

    // The first leaves 2 days in the ledger: the second no longer fits.
    expect((await approve(a.manager, r1)).status).toBe(200);
    const refused = await approve(a.manager, r2);
    expect(refused.status).toBe(409);
    const problem = (await refused.json()) as ProblemDetails;
    expect(problem.code).toBe("INSUFFICIENT_BALANCE");
    expect(problem.detail).not.toContain(a.report.employeeId);

    // Nothing was booked for the refused request, and it stays pending.
    expect(await usageCount(a.report.employeeId)).toBe(used + 1);
    const status = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) => (await leave.getLeaveRequestById(tx, r2))?.status,
    );
    expect(status).toBe("pending");
  });

  it("lets a policy with allowNegativeBalance overdraw at submission and approval", async () => {
    await credit(a.peer.employeeId, lenientType, 1.5);

    // Mon-Wed 1-3 March: 3 days against 1.5.
    const first = await submit(a.peer, lenientType, "2027-03-01", "2027-03-03");
    expect(first.status).toBe(201);
    const second = await submit(
      a.peer,
      lenientType,
      "2027-03-08",
      "2027-03-08",
    );
    expect(second.status).toBe(201);

    const { id } = (await first.json()) as { id: string };
    expect((await approve(a.admin, id)).status).toBe(200);
    const { id: id2 } = (await second.json()) as { id: string };
    expect((await approve(a.admin, id2)).status).toBe(200);
  });
});
