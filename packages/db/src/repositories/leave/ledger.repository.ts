// Append-only leave ledger (LEA-005): entries and balance totals.
import { totalLedger, type LedgerTotals } from "@librehr/core";
import type { TenantTx } from "../../with-tenant.js";
import type { LeaveLedgerRow } from "./types.js";

export class LeaveLedgerRepository {
  async getLedgerEntries(
    tx: TenantTx,
    employeeId: string,
  ): Promise<LeaveLedgerRow[]> {
    return tx<LeaveLedgerRow[]>`
      SELECT id, organization_id as "organizationId", employee_id as "employeeId",
             leave_type_id as "leaveTypeId", entry_type as "entryType", amount::float as amount, unit,
             source_ref as "sourceRef", note, effective_date::text as "effectiveDate",
             created_at as "createdAt"
      FROM leave_ledger
      WHERE employee_id = ${employeeId}
      ORDER BY effective_date ASC, created_at ASC
    `;
  }

  async appendLedgerEntry(
    tx: TenantTx,
    data: {
      employeeId: string;
      /**
       * Leave type the entry counts toward (LEA-005). Null only for an
       * adjustment HR explicitly books as unassigned.
       */
      leaveTypeId: string | null;
      entryType: string;
      amount: number;
      unit?: string | undefined;
      sourceRef?: string | null | undefined;
      note?: string | null | undefined;
      /** Business date in the employee's location (or organization) zone. */
      effectiveDate: string;
    },
  ): Promise<LeaveLedgerRow> {
    const effectiveDate = data.effectiveDate;
    const rows = await tx<LeaveLedgerRow[]>`
      INSERT INTO leave_ledger (
        employee_id, leave_type_id, entry_type, amount, unit,
        source_ref, note, effective_date
      ) VALUES (
        ${data.employeeId},
        ${data.leaveTypeId},
        ${data.entryType},
        ${data.amount},
        ${data.unit ?? "days"},
        ${data.sourceRef ?? null},
        ${data.note ?? null},
        ${effectiveDate}
      )
      RETURNING id, organization_id as "organizationId", employee_id as "employeeId",
                leave_type_id as "leaveTypeId", entry_type as "entryType", amount::float as amount, unit,
                source_ref as "sourceRef", note, effective_date::text as "effectiveDate",
                created_at as "createdAt"
    `;
    return rows[0]!;
  }

  /**
   * Whole-ledger totals of one employee. The arithmetic is `totalLedger` in
   * `@librehr/core` (integer cents of a day); this only loads the entries.
   */
  async calculateBalance(
    tx: TenantTx,
    employeeId: string,
  ): Promise<LedgerTotals> {
    return totalLedger(await this.getLedgerEntries(tx, employeeId));
  }
}
