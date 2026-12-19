import type { TenantTx } from "../with-tenant.js";

/** One policy assignment, with the policy it points to (LEA-002). */
export interface AccrualAssignmentRow {
  assignmentId: string;
  employeeId: string;
  /** Null when the policy is missing or belongs to another tenant. */
  policyId: string | null;
  /** Leave type of the policy (LEA-005); null when the policy is missing. */
  leaveTypeId: string | null;
  annualAllowanceDays: number | null;
  accrualMethod: string | null;
  /**
   * Full-time week of the policy's collective agreement (migration 0034);
   * null: the policy is not prorated for part-time contracts.
   */
  fullTimeHoursPerWeek: number | null;
  /** `effective_from` of the assignment (local date). */
  start: string;
  /**
   * Day before the next assignment of the same employee and leave type, or
   * null while this is the latest one.
   */
  end: string | null;
}

/** Reads and writes of the periodic leave accrual job (LEA-002). */
export interface AccrualEntry {
  employeeId: string;
  /** The policy's leave type: the balance this accrual counts toward. */
  leaveTypeId: string;
  amount: number;
  sourceRef: string;
  /** Business date in the organization's zone. */
  effectiveDate: string;
}

/** Rows per accrual insert statement (7 bound values each). */
export const ACCRUAL_INSERT_BATCH = 500;

/** Identity of an accrual entry within an organization's ledger. */
export const accrualEntryKey = (e: {
  employeeId: string;
  sourceRef: string;
}): string => `${e.employeeId}:${e.sourceRef}`;

export class LeaveAccrualRepository {
  /**
   * Assignments of the current tenant that apply on some day of
   * [from, to]. An assignment stays in force until the next assignment for
   * the same employee and leave type takes over.
   */
  async listAssignmentsOverlapping(
    tx: TenantTx,
    from: string,
    to: string,
  ): Promise<AccrualAssignmentRow[]> {
    const orgId = tx.__tenantContext.organizationId;
    return tx<AccrualAssignmentRow[]>`
      SELECT w.assignment_id AS "assignmentId", w.employee_id AS "employeeId",
             w.policy_id AS "policyId", w.leave_type_id AS "leaveTypeId",
             w.annual_allowance_days AS "annualAllowanceDays",
             w.accrual_method AS "accrualMethod",
             w.full_time_hours_per_week AS "fullTimeHoursPerWeek",
             w.start_date::text AS "start", w.end_date::text AS "end"
      FROM (
        SELECT a.id AS assignment_id, a.employee_id, p.id AS policy_id,
               p.leave_type_id,
               p.annual_allowance_days::float AS annual_allowance_days,
               p.accrual_method,
               p.full_time_hours_per_week::float AS full_time_hours_per_week,
               a.effective_from AS start_date,
               LEAD(a.effective_from) OVER (
                 PARTITION BY a.employee_id, p.leave_type_id
                 ORDER BY a.effective_from, a.created_at, a.id
               ) - 1 AS end_date
        FROM leave_policy_assignments a
        LEFT JOIN leave_policies p
          ON p.id = a.leave_policy_id AND p.organization_id = ${orgId}
        WHERE a.organization_id = ${orgId}
      ) w
      WHERE w.start_date <= ${to}::date
        AND (w.end_date IS NULL OR w.end_date >= ${from}::date)
        -- A same-day replacement leaves an empty window (end before start).
        AND (w.end_date IS NULL OR w.end_date >= w.start_date)
      ORDER BY w.employee_id, w.start_date, w.assignment_id
    `;
  }

  /**
   * Accrual already in the ledger for each employee and policy in `year`, in
   * integer cents of a day. Entries are matched by their source reference,
   * `accrual:<policyId>:<YYYY-MM>`, so a policy's total ignores other
   * policies of the same employee.
   */
  async listAccruedCents(
    tx: TenantTx,
    year: number,
  ): Promise<{ employeeId: string; policyId: string; cents: number }[]> {
    const orgId = tx.__tenantContext.organizationId;
    return tx<{ employeeId: string; policyId: string; cents: number }[]>`
      SELECT employee_id AS "employeeId",
             split_part(source_ref, ':', 2) AS "policyId",
             SUM(round(amount * 100))::int AS cents
      FROM leave_ledger
      WHERE organization_id = ${orgId}
        AND entry_type = 'accrual'
        AND source_ref LIKE ${`accrual:%:${year}-%`}
      GROUP BY 1, 2
    `;
  }

  /**
   * Appends accrual entries once each, with one multi-row insert per
   * {@link ACCRUAL_INSERT_BATCH} entries: an entry whose employee and
   * `sourceRef` already exist is ignored (unique index
   * `leave_ledger_accrual_once`), also when it repeats inside `entries`.
   * Returns {@link accrualEntryKey} of the entries that were written.
   */
  async appendAccrualsOnce(
    tx: TenantTx,
    entries: readonly AccrualEntry[],
  ): Promise<Set<string>> {
    const written = new Set<string>();
    for (let i = 0; i < entries.length; i += ACCRUAL_INSERT_BATCH) {
      const rows = entries.slice(i, i + ACCRUAL_INSERT_BATCH).map((e) => ({
        employee_id: e.employeeId,
        leave_type_id: e.leaveTypeId,
        entry_type: "accrual",
        amount: e.amount,
        unit: "days",
        source_ref: e.sourceRef,
        effective_date: e.effectiveDate,
      }));
      const inserted = await tx<{ employeeId: string; sourceRef: string }[]>`
        INSERT INTO leave_ledger ${tx(
          rows,
          "employee_id",
          "leave_type_id",
          "entry_type",
          "amount",
          "unit",
          "source_ref",
          "effective_date",
        )}
        ON CONFLICT (organization_id, employee_id, source_ref)
          WHERE entry_type = 'accrual'
        DO NOTHING
        RETURNING employee_id as "employeeId", source_ref as "sourceRef"
      `;
      for (const row of inserted) written.add(accrualEntryKey(row));
    }
    return written;
  }
}
