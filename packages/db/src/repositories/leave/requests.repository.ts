// Leave requests (LEA-003, LEA-004): reads, create, decide, cancel and the team calendar.
import type { TenantTx } from "../../with-tenant.js";
import { LeaveLedgerRepository } from "./ledger.repository.js";
import type {
  CancelLeaveRequestResult,
  LeaveRequestRow,
  TeamAbsenceRow,
} from "./types.js";

export class LeaveRequestsRepository {
  private readonly ledger = new LeaveLedgerRepository();

  async getLeaveRequests(
    tx: TenantTx,
    filters: {
      employeeId?: string | undefined;
      managerEmployeeId?: string | undefined;
      status?: string | undefined;
      /** Requests whose start date falls in this calendar year. */
      year?: number | undefined;
      /**
       * Page of the result, newest start date first. Without it every
       * matching row is returned: only for callers already bounded to one
       * employee or to pending requests.
       */
      page?: { limit: number; offset: number } | undefined;
    } = {},
  ): Promise<LeaveRequestRow[]> {
    // A date range, not EXTRACT(YEAR ...), so leave_requests_dates_idx applies.
    const yearStart = filters.year ? `${filters.year}-01-01` : null;
    const yearEnd = filters.year ? `${filters.year + 1}-01-01` : null;
    return tx<LeaveRequestRow[]>`
      SELECT r.id, r.organization_id as "organizationId", r.employee_id as "employeeId",
             CONCAT(e.first_name, ' ', e.last_name) as "employeeName",
             r.leave_type_id as "leaveTypeId", t.name as "leaveTypeName",
             t.code as "leaveTypeCode", t.color as "leaveTypeColor",
             r.start_date::text as "startDate", r.end_date::text as "endDate",
             r.half_day_start as "halfDayStart", r.half_day_end as "halfDayEnd",
             r.working_days::float as "workingDays", r.status, r.notes,
             r.approver_id as "approverId",
             CONCAT(a.first_name, ' ', a.last_name) as "approverName",
             r.decided_at as "decidedAt", r.decision_reason as "decisionReason",
             r.reversal_ledger_entry_id as "reversalLedgerEntryId",
             r.created_at as "createdAt", r.updated_at as "updatedAt"
      FROM leave_requests r
      JOIN employees e ON e.id = r.employee_id
      JOIN leave_types t ON t.id = r.leave_type_id
      LEFT JOIN employees a ON a.id = r.approver_id
      WHERE r.organization_id = ${tx.__tenantContext.organizationId}
        AND e.organization_id = ${tx.__tenantContext.organizationId}
        AND t.organization_id = ${tx.__tenantContext.organizationId}
        AND (${filters.managerEmployeeId ?? null}::uuid IS NULL OR e.manager_id = ${filters.managerEmployeeId ?? null} OR e.id = ${filters.managerEmployeeId ?? null})
        AND (${filters.employeeId ?? null}::uuid IS NULL OR r.employee_id = ${filters.employeeId ?? null})
        AND (${filters.status ?? null}::text IS NULL OR r.status = ${filters.status ?? null})
        AND (${yearStart}::date IS NULL OR (r.start_date >= ${yearStart}::date AND r.start_date < ${yearEnd}::date))
      ORDER BY r.start_date DESC, r.created_at DESC, r.id DESC
      LIMIT ${filters.page?.limit ?? null} OFFSET ${filters.page?.offset ?? 0}
    `;
  }

  /**
   * Serializes the writers of one employee's leave requests until the
   * transaction ends (LEA-004): the overlap and balance checks of a new
   * request and its insert then see every earlier request. Other employees
   * are not blocked.
   */
  async lockEmployeeRequests(tx: TenantTx, employeeId: string): Promise<void> {
    const lockKey = `leave_requests:${tx.__tenantContext.organizationId}:${employeeId}`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
  }

  async getLeaveRequestById(
    tx: TenantTx,
    id: string,
  ): Promise<LeaveRequestRow | null> {
    const rows = await tx<LeaveRequestRow[]>`
      SELECT r.id, r.organization_id as "organizationId", r.employee_id as "employeeId",
             CONCAT(e.first_name, ' ', e.last_name) as "employeeName",
             r.leave_type_id as "leaveTypeId", t.name as "leaveTypeName",
             t.code as "leaveTypeCode", t.color as "leaveTypeColor",
             r.start_date::text as "startDate", r.end_date::text as "endDate",
             r.half_day_start as "halfDayStart", r.half_day_end as "halfDayEnd",
             r.working_days::float as "workingDays", r.status, r.notes,
             r.approver_id as "approverId",
             CONCAT(a.first_name, ' ', a.last_name) as "approverName",
             r.decided_at as "decidedAt", r.decision_reason as "decisionReason",
             r.reversal_ledger_entry_id as "reversalLedgerEntryId",
             r.created_at as "createdAt", r.updated_at as "updatedAt"
      FROM leave_requests r
      JOIN employees e ON e.id = r.employee_id
      JOIN leave_types t ON t.id = r.leave_type_id
      LEFT JOIN employees a ON a.id = r.approver_id
      WHERE r.id = ${id}
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  async createLeaveRequest(
    tx: TenantTx,
    data: {
      employeeId: string;
      leaveTypeId: string;
      startDate: string;
      endDate: string;
      halfDayStart?: boolean | undefined;
      halfDayEnd?: boolean | undefined;
      workingDays: number;
      notes?: string | null | undefined;
    },
  ): Promise<LeaveRequestRow> {
    const rows = await tx<LeaveRequestRow[]>`
      INSERT INTO leave_requests (
        employee_id, leave_type_id, start_date, end_date,
        half_day_start, half_day_end, working_days, notes, status
      ) VALUES (
        ${data.employeeId},
        ${data.leaveTypeId},
        ${data.startDate},
        ${data.endDate},
        ${data.halfDayStart ?? false},
        ${data.halfDayEnd ?? false},
        ${data.workingDays},
        ${data.notes ?? null},
        'pending'
      )
      RETURNING id, organization_id as "organizationId", employee_id as "employeeId",
                leave_type_id as "leaveTypeId", start_date::text as "startDate",
                end_date::text as "endDate", half_day_start as "halfDayStart",
                half_day_end as "halfDayEnd", working_days::float as "workingDays",
                status, notes, approver_id as "approverId", decided_at as "decidedAt",
                decision_reason as "decisionReason", reversal_ledger_entry_id as "reversalLedgerEntryId",
                created_at as "createdAt", updated_at as "updatedAt"
    `;
    const full = await this.getLeaveRequestById(tx, rows[0]!.id);
    return full!;
  }

  /**
   * Locks the row for the rest of the transaction and returns its status, so
   * two approvers deciding at once are serialised and the second sees the
   * first one's decision (LEA-004 / TIM-003: decided once).
   */
  async lockForDecision(tx: TenantTx, id: string): Promise<string | null> {
    const rows = await tx<{ status: string }[]>`
      SELECT status FROM leave_requests
      WHERE id = ${id} AND organization_id = ${tx.__tenantContext.organizationId}
      FOR UPDATE
    `;
    return rows[0]?.status ?? null;
  }

  /**
   * `approverId` is null only for a request approved at submission because
   * its leave type requires no approval (LEA-001).
   */
  async approveLeaveRequest(
    tx: TenantTx,
    id: string,
    approverId: string | null,
    reason?: string | undefined,
  ): Promise<LeaveRequestRow> {
    const req = await this.getLeaveRequestById(tx, id);
    if (!req) throw new Error("Leave request not found");
    if (req.status !== "pending")
      throw new Error("Only pending requests can be approved");

    // 1. Update request status to approved
    await tx`
      UPDATE leave_requests
      SET status = 'approved', approver_id = ${approverId},
          decision_reason = ${reason ?? null}, decided_at = now(), updated_at = now()
      WHERE id = ${id}
    `;

    // 2. Append usage entry to leave_ledger (negative amount)
    await this.ledger.appendLedgerEntry(tx, {
      employeeId: req.employeeId,
      leaveTypeId: req.leaveTypeId,
      entryType: "usage",
      amount: -Math.abs(req.workingDays),
      sourceRef: id,
      note: `Approved leave request ${req.startDate} to ${req.endDate}`,
      effectiveDate: req.startDate,
    });

    const updated = await this.getLeaveRequestById(tx, id);
    return updated!;
  }

  async rejectLeaveRequest(
    tx: TenantTx,
    id: string,
    approverId: string,
    reason?: string | undefined,
  ): Promise<LeaveRequestRow> {
    const req = await this.getLeaveRequestById(tx, id);
    if (!req) throw new Error("Leave request not found");
    if (req.status !== "pending")
      throw new Error("Only pending requests can be rejected");

    await tx`
      UPDATE leave_requests
      SET status = 'rejected', approver_id = ${approverId},
          decision_reason = ${reason ?? null}, decided_at = now(), updated_at = now()
      WHERE id = ${id}
    `;

    const updated = await this.getLeaveRequestById(tx, id);
    return updated!;
  }

  /**
   * A compensating reversal takes effect on the request's start date, the
   * date of the usage it cancels, so both land in the same leave year: a
   * future request cancelled before a year-end close must not inflate the
   * closing year's balance (an enforced close would forfeit days never
   * used). The ledger stays append-only. The decision reason is kept: who
   * cancelled is in the `leave.request.cancel` audit entry, and an
   * approver's reason (for example a LEA-004 self-approval) must survive
   * cancellation.
   *
   * The row is locked first, so two cancellations at once cannot both
   * append a reversal. An expected refusal is a result, not a thrown
   * message, so callers never have to forward error text to a client.
   */
  async cancelLeaveRequest(
    tx: TenantTx,
    id: string,
  ): Promise<CancelLeaveRequestResult> {
    const lockedStatus = await this.lockForDecision(tx, id);
    if (lockedStatus === null) return { ok: false, reason: "NOT_FOUND" };
    if (lockedStatus === "cancelled" || lockedStatus === "rejected") {
      return { ok: false, reason: "NOT_CANCELLABLE" };
    }
    const req = await this.getLeaveRequestById(tx, id);
    if (!req) return { ok: false, reason: "NOT_FOUND" };

    let reversalEntryId: string | null = null;

    // If request was approved, create compensating reversal entry in leave_ledger
    if (req.status === "approved") {
      const reversal = await this.ledger.appendLedgerEntry(tx, {
        employeeId: req.employeeId,
        leaveTypeId: req.leaveTypeId,
        entryType: "reversal",
        amount: Math.abs(req.workingDays),
        sourceRef: id,
        note: `Compensating reversal for cancelled request ${req.startDate} to ${req.endDate}`,
        effectiveDate: req.startDate,
      });
      reversalEntryId = reversal.id;
    }

    await tx`
      UPDATE leave_requests
      SET status = 'cancelled', reversal_ledger_entry_id = ${reversalEntryId},
          updated_at = now()
      WHERE id = ${id}
    `;

    const updated = await this.getLeaveRequestById(tx, id);
    return { ok: true, request: updated! };
  }

  async getTeamAbsences(
    tx: TenantTx,
    options: {
      startDate: string;
      endDate: string;
      departmentId?: string | undefined;
      /**
       * ORG-007: also match departmentId against secondary memberships that
       * overlap the absence within the window. Default false (primary only).
       */
      includeSecondary?: boolean | undefined;
      /** ORG-007: members of this group during the absence. */
      groupId?: string | undefined;
    },
  ): Promise<TeamAbsenceRow[]> {
    const orgId = tx.__tenantContext.organizationId;
    const departmentId = options.departmentId ?? null;
    const groupId = options.groupId ?? null;
    // A membership counts when it overlaps the absence days inside the window.
    const overlapsAbsence = () => tx`
      em.organization_id = ${orgId} AND em.employee_id = r.employee_id
      AND em.start_date <= LEAST(r.end_date, ${options.endDate}::date)
      AND (em.end_date IS NULL
        OR em.end_date >= GREATEST(r.start_date, ${options.startDate}::date))
    `;
    return tx<TeamAbsenceRow[]>`
      SELECT r.id as "requestId", r.employee_id as "employeeId",
             CONCAT(e.first_name, ' ', e.last_name) as "employeeName",
             e.user_id as "employeeUserId", manager.user_id as "managerUserId",
             e.department_id as "departmentId", d.name as "departmentName",
             r.start_date::text as "startDate", r.end_date::text as "endDate",
             r.half_day_start as "halfDayStart", r.half_day_end as "halfDayEnd",
             t.code as "leaveTypeCode", t.name as "leaveTypeName",
             r.status
      FROM leave_requests r
      JOIN employees e ON e.id = r.employee_id
      LEFT JOIN employees manager ON manager.id = e.manager_id AND manager.organization_id = ${tx.__tenantContext.organizationId}
      JOIN leave_types t ON t.id = r.leave_type_id
      LEFT JOIN departments d ON d.id = e.department_id
      WHERE r.organization_id = ${tx.__tenantContext.organizationId}
        AND e.organization_id = ${tx.__tenantContext.organizationId}
        AND t.organization_id = ${tx.__tenantContext.organizationId}
        AND r.status = 'approved'
        AND r.start_date <= ${options.endDate}
        AND r.end_date >= ${options.startDate}
        AND (${departmentId}::uuid IS NULL OR e.department_id = ${departmentId}
          OR (${options.includeSecondary === true}::boolean AND EXISTS (
            SELECT 1 FROM employee_memberships em
            WHERE em.department_id = ${departmentId} AND ${overlapsAbsence()}
          )))
        AND (${groupId}::uuid IS NULL OR EXISTS (
          SELECT 1 FROM employee_memberships em
          WHERE em.group_id = ${groupId} AND ${overlapsAbsence()}
        ))
      ORDER BY r.start_date ASC
    `;
  }
}
