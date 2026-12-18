import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant } from "../src/with-tenant.js";
import { LeaveRepository } from "../src/repositories/leave.repository.js";
import { EmployeeRepository } from "../src/repositories/employee.repository.js";
import { yearEndBalance } from "@librehr/core";

describe("LeaveRepository & Ledger Invariance (LEA-001, LEA-004, LEA-005)", () => {
  let db: TestDatabase | null = null;
  const leaveRepo = new LeaveRepository();
  const employeeRepo = new EmployeeRepository();

  beforeAll(async () => {
    db = await getTestDatabase();
    if (db) {
      await runMigrations(db.connectionString);
    }
  });

  afterAll(async () => {
    if (db) {
      await db.close();
    }
  });

  it("handles request lifecycle, ledger append-only fold, and compensating cancellation entry", async () => {
    if (!db) return;

    const orgId = "10000000-0000-0000-0000-000000000099";
    await db.sql`
      INSERT INTO "organizations" ("id", "name", "slug")
      VALUES (${orgId}, 'Leave Corp', 'leave-corp')
      ON CONFLICT ("id") DO NOTHING
    `;

    await withTenant(db.sql, { organizationId: orgId }, async (tx) => {
      // 1. Create Employee & Approver
      const employee = await employeeRepo.create(tx, {
        firstName: "Marc",
        lastName: "Serra",
        email: "marc.serra@leave.test",
      });

      const approver = await employeeRepo.create(tx, {
        firstName: "Laura",
        lastName: "Bosch",
        email: "laura.bosch@leave.test",
      });

      // 2. Create Leave Type
      const leaveType = await leaveRepo.createLeaveType(tx, {
        name: "Vacances 2026",
        code: "vacation",
        isPaid: true,
        requiresApproval: true,
      });
      expect(leaveType.id).toBeDefined();

      // 3. Initial Accrual: grant 22 days
      await leaveRepo.appendLedgerEntry(tx, {
        employeeId: employee.id,
        leaveTypeId: leaveType.id,
        entryType: "accrual",
        amount: 22,
        note: "Initial 2026 allocation",
        effectiveDate: "2026-01-01",
      });

      let balance = await leaveRepo.calculateBalance(tx, employee.id);
      expect(balance.currentBalance).toBe(22);

      // 4. Submit Leave Request for 5 days
      const req = await leaveRepo.createLeaveRequest(tx, {
        employeeId: employee.id,
        leaveTypeId: leaveType.id,
        startDate: "2026-07-06",
        endDate: "2026-07-10",
        workingDays: 5,
        notes: "Summer vacation",
      });
      expect(req.status).toBe("pending");

      // Balance before approval is still 22
      balance = await leaveRepo.calculateBalance(tx, employee.id);
      expect(balance.currentBalance).toBe(22);

      // 5. Approve Request -> appends usage (-5) to ledger
      const approved = await leaveRepo.approveLeaveRequest(
        tx,
        req.id,
        approver.id,
      );
      expect(approved.status).toBe("approved");

      balance = await leaveRepo.calculateBalance(tx, employee.id);
      expect(balance.currentBalance).toBe(17);
      expect(balance.totalUsed).toBe(5);

      // 6. Cancel Request -> appends compensating reversal (+5) to ledger
      const outcome = await leaveRepo.cancelLeaveRequest(tx, req.id);
      if (!outcome.ok) throw new Error(`cancel refused: ${outcome.reason}`);
      const cancelled = outcome.request;
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.reversalLedgerEntryId).toBeDefined();
      const reversal = (await leaveRepo.getLedgerEntries(tx, employee.id)).find(
        (e) => e.id === cancelled.reversalLedgerEntryId,
      );
      // The reversal takes effect on the date of the usage it compensates.
      expect(reversal?.effectiveDate).toBe("2026-07-06");

      // Final balance is fully restored to 22 via compensating entry
      balance = await leaveRepo.calculateBalance(tx, employee.id);
      expect(balance.currentBalance).toBe(22);

      // A second cancel is refused as a result and appends nothing.
      expect(await leaveRepo.cancelLeaveRequest(tx, req.id)).toEqual({
        ok: false,
        reason: "NOT_CANCELLABLE",
      });
      expect(
        await leaveRepo.cancelLeaveRequest(
          tx,
          "00000000-0000-4000-8000-000000000000",
        ),
      ).toEqual({ ok: false, reason: "NOT_FOUND" });
      balance = await leaveRepo.calculateBalance(tx, employee.id);
      expect(balance.currentBalance).toBe(22);
    });
  });

  it("dates the reversal of cancelled future leave in the leave's own year (finding 18)", async () => {
    if (!db) return;
    const orgId = "10000000-0000-0000-0000-000000000098";
    await db.sql`
      INSERT INTO "organizations" ("id", "name", "slug")
      VALUES (${orgId}, 'Year End Corp', 'year-end-corp')
      ON CONFLICT ("id") DO NOTHING
    `;
    await withTenant(db.sql, { organizationId: orgId }, async (tx) => {
      const employee = await employeeRepo.create(tx, {
        firstName: "Anna",
        lastName: "Puig",
        email: "anna.puig@year-end.test",
      });
      const approver = await employeeRepo.create(tx, {
        firstName: "Pau",
        lastName: "Vidal",
        email: "pau.vidal@year-end.test",
      });
      const leaveType = await leaveRepo.createLeaveType(tx, {
        name: "Vacances",
        code: "vacation",
        isPaid: true,
        requiresApproval: true,
      });
      await leaveRepo.appendLedgerEntry(tx, {
        employeeId: employee.id,
        leaveTypeId: leaveType.id,
        entryType: "accrual",
        amount: 12,
        effectiveDate: "2026-01-01",
      });
      // Approved in 2026 for March 2027, cancelled before the 2026 close.
      const req = await leaveRepo.createLeaveRequest(tx, {
        employeeId: employee.id,
        leaveTypeId: leaveType.id,
        startDate: "2027-03-01",
        endDate: "2027-03-12",
        workingDays: 10,
      });
      await leaveRepo.approveLeaveRequest(tx, req.id, approver.id);
      const outcome = await leaveRepo.cancelLeaveRequest(tx, req.id);
      expect(outcome.ok).toBe(true);

      const entries = await leaveRepo.getLedgerEntries(tx, employee.id);
      // The 2026 close sees the 12 unused days, not 22: an enforced close
      // must not forfeit days the employee never took.
      expect(yearEndBalance(entries, leaveType.id, 2026).balanceCents).toBe(
        1200,
      );
      expect(yearEndBalance(entries, leaveType.id, 2027).balanceCents).toBe(
        1200,
      );
    });
  });
});
