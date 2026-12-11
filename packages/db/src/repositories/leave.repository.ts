import type { TenantTx } from "../with-tenant.js";

export interface LeaveTypeRow {
  id: string;
  organizationId: string;
  name: string;
  code: string;
  isPaid: boolean;
  requiresApproval: boolean;
  requiresAttachment: boolean;
  legalReference: string | null;
  description: string | null;
  halfDaysAllowed: boolean;
  countsWorkingDays: boolean;
  color: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface LeavePolicyRow {
  id: string;
  organizationId: string;
  leaveTypeId: string;
  name: string;
  annualAllowanceDays: number;
  accrualMethod: string;
  carryoverMaxDays: number;
  carryoverExpiryMonths: number;
  allowNegativeBalance: boolean;
  /** LEA-002 (0034): null keeps FTE 1.0 (no part-time proration). */
  fullTimeHoursPerWeek: number | null;
  /** LEA-002 (0036): opt-in carry-over cap, forfeit and expiry. */
  carryoverEnforced: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const POLICY_COLUMNS = `id, organization_id as "organizationId", leave_type_id as "leaveTypeId",
  name, annual_allowance_days::float as "annualAllowanceDays",
  accrual_method as "accrualMethod", carryover_max_days::float as "carryoverMaxDays",
  carryover_expiry_months as "carryoverExpiryMonths",
  allow_negative_balance as "allowNegativeBalance",
  full_time_hours_per_week::float as "fullTimeHoursPerWeek",
  carryover_enforced as "carryoverEnforced",
  created_at as "createdAt", updated_at as "updatedAt"`;

export interface LeaveLedgerRow {
  id: string;
  organizationId: string;
  employeeId: string;
  /** LEA-005: null only for legacy entries whose origin was not recorded. */
  leaveTypeId: string | null;
  entryType: string; // accrual, usage, adjustment, carryover, expiry, reversal
  amount: number;
  unit: string;
  sourceRef: string | null;
  note: string | null;
  effectiveDate: string;
  createdAt: Date;
}

export interface LeaveRequestRow {
  id: string;
  organizationId: string;
  employeeId: string;
  employeeName?: string | undefined;
  leaveTypeId: string;
  leaveTypeName?: string | undefined;
  leaveTypeCode?: string | undefined;
  leaveTypeColor?: string | undefined;
  startDate: string;
  endDate: string;
  halfDayStart: boolean;
  halfDayEnd: boolean;
  workingDays: number;
  status: string; // pending, approved, rejected, cancelled
  notes: string | null;
  approverId: string | null;
  approverName?: string | null | undefined;
  decidedAt: Date | null;
  decisionReason: string | null;
  reversalLedgerEntryId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Outcome of cancelling a leave request: the cancelled row, or why it could
 * not be cancelled (unknown in this tenant, or already rejected/cancelled).
 */
export type CancelLeaveRequestResult =
  | { ok: true; request: LeaveRequestRow }
  | { ok: false; reason: "NOT_FOUND" | "NOT_CANCELLABLE" };

export interface TeamAbsenceRow {
  requestId: string;
  employeeId: string;
  employeeName: string;
  employeeUserId: string | null;
  managerUserId: string | null;
  departmentId: string | null;
  departmentName: string | null;
  startDate: string;
  endDate: string;
  halfDayStart: boolean;
  halfDayEnd: boolean;
  leaveTypeCode: string;
  leaveTypeName: string;
  status: string;
}

/** A live member who might decide a leave request (LEA-004 exception). */
export interface LeaveDeciderCandidate {
  userId: string;
  role: string;
  /** Linked to the requester's manager employee. */
  isManager: boolean;
  /** Linked to an active LEA-008 delegate of the requester's manager. */
  isDelegate: boolean;
  /**
   * Current role of the requester's manager while that manager can still
   * sign in (null when expired, terminated or without a membership). A
   * delegation counts only when this role approves for others.
   */
  delegatorRole: string | null;
}

export class LeaveRepository {
  async getLeaveTypes(tx: TenantTx): Promise<LeaveTypeRow[]> {
    return tx<LeaveTypeRow[]>`
      SELECT id, organization_id as "organizationId", name, code,
             is_paid as "isPaid", requires_approval as "requiresApproval",
             requires_attachment as "requiresAttachment",
             legal_reference as "legalReference", description,
             half_days_allowed as "halfDaysAllowed", counts_working_days as "countsWorkingDays",
             color, created_at as "createdAt", updated_at as "updatedAt"
      FROM leave_types
      ORDER BY name ASC
    `;
  }

  /** A leave type of the current tenant, or null (RLS hides other tenants). */
  async findLeaveTypeById(
    tx: TenantTx,
    id: string,
  ): Promise<LeaveTypeRow | null> {
    const rows = await tx<LeaveTypeRow[]>`
      SELECT id, organization_id as "organizationId", name, code,
             is_paid as "isPaid", requires_approval as "requiresApproval",
             requires_attachment as "requiresAttachment",
             legal_reference as "legalReference", description,
             half_days_allowed as "halfDaysAllowed", counts_working_days as "countsWorkingDays",
             color, created_at as "createdAt", updated_at as "updatedAt"
      FROM leave_types
      WHERE id = ${id} AND organization_id = ${tx.__tenantContext.organizationId}
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  /**
   * Leave types the employee has ever been assigned a policy for
   * (LEA-002/LEA-004). Only these are entitlements whose balance limits a
   * request; any other type (sick leave, statutory permits) never is.
   */
  async listPolicyLeaveTypeIds(
    tx: TenantTx,
    employeeId: string,
  ): Promise<Set<string>> {
    const orgId = tx.__tenantContext.organizationId;
    const rows = await tx<{ leaveTypeId: string }[]>`
      SELECT DISTINCT p.leave_type_id AS "leaveTypeId"
      FROM leave_policy_assignments a
      JOIN leave_policies p ON p.id = a.leave_policy_id
      WHERE a.organization_id = ${orgId}
        AND p.organization_id = ${orgId}
        AND a.employee_id = ${employeeId}
    `;
    return new Set(rows.map((r) => r.leaveTypeId));
  }

  async createLeaveType(
    tx: TenantTx,
    data: {
      name: string;
      code: string;
      isPaid?: boolean | undefined;
      requiresApproval?: boolean | undefined;
      requiresAttachment?: boolean | undefined;
      legalReference?: string | undefined;
      description?: string | undefined;
      halfDaysAllowed?: boolean | undefined;
      countsWorkingDays?: boolean | undefined;
      color?: string | undefined;
    },
  ): Promise<LeaveTypeRow> {
    const rows = await tx<LeaveTypeRow[]>`
      INSERT INTO leave_types (
        name, code, is_paid, requires_approval,
        requires_attachment, legal_reference, description,
        half_days_allowed, counts_working_days, color
      ) VALUES (
        ${data.name},
        ${data.code},
        ${data.isPaid ?? true},
        ${data.requiresApproval ?? true},
        ${data.requiresAttachment ?? false},
        ${data.legalReference ?? null},
        ${data.description ?? null},
        ${data.halfDaysAllowed ?? true},
        ${data.countsWorkingDays ?? true},
        ${data.color ?? "#3b82f6"}
      )
      RETURNING id, organization_id as "organizationId", name, code,
                is_paid as "isPaid", requires_approval as "requiresApproval",
                requires_attachment as "requiresAttachment",
                legal_reference as "legalReference", description,
                half_days_allowed as "halfDaysAllowed", counts_working_days as "countsWorkingDays",
                color, created_at as "createdAt", updated_at as "updatedAt"
    `;
    return rows[0]!;
  }

  async getLeavePolicies(tx: TenantTx): Promise<LeavePolicyRow[]> {
    return tx<LeavePolicyRow[]>`
      SELECT ${tx.unsafe(POLICY_COLUMNS)}
      FROM leave_policies
      ORDER BY name ASC
    `;
  }

  async createLeavePolicy(
    tx: TenantTx,
    data: {
      leaveTypeId: string;
      name: string;
      annualAllowanceDays?: number | undefined;
      accrualMethod?: string | undefined;
      carryoverMaxDays?: number | undefined;
      carryoverExpiryMonths?: number | undefined;
      allowNegativeBalance?: boolean | undefined;
      fullTimeHoursPerWeek?: number | null | undefined;
      carryoverEnforced?: boolean | undefined;
    },
  ): Promise<LeavePolicyRow> {
    const rows = await tx<LeavePolicyRow[]>`
      INSERT INTO leave_policies (
        leave_type_id, name, annual_allowance_days, accrual_method,
        carryover_max_days, carryover_expiry_months, allow_negative_balance,
        full_time_hours_per_week, carryover_enforced
      ) VALUES (
        ${data.leaveTypeId},
        ${data.name},
        ${data.annualAllowanceDays ?? 22.0},
        ${data.accrualMethod ?? "monthly"},
        ${data.carryoverMaxDays ?? 5.0},
        ${data.carryoverExpiryMonths ?? 3},
        ${data.allowNegativeBalance ?? false},
        ${data.fullTimeHoursPerWeek ?? null},
        ${data.carryoverEnforced ?? false}
      )
      RETURNING ${tx.unsafe(POLICY_COLUMNS)}
    `;
    return rows[0]!;
  }

  /**
   * Locks one policy of the current tenant for an update and returns its
   * current full-time week and its leave type's code, or null.
   */
  async lockLeavePolicy(
    tx: TenantTx,
    id: string,
  ): Promise<{
    fullTimeHoursPerWeek: number | null;
    carryoverEnforced: boolean;
    leaveTypeCode: string;
  } | null> {
    const orgId = tx.__tenantContext.organizationId;
    const rows = await tx<
      {
        fullTimeHoursPerWeek: number | null;
        carryoverEnforced: boolean;
        leaveTypeCode: string;
      }[]
    >`
      SELECT p.full_time_hours_per_week::float AS "fullTimeHoursPerWeek",
             p.carryover_enforced AS "carryoverEnforced",
             t.code AS "leaveTypeCode"
      FROM leave_policies p
      JOIN leave_types t ON t.id = p.leave_type_id AND t.organization_id = ${orgId}
      WHERE p.id = ${id} AND p.organization_id = ${orgId}
      FOR UPDATE OF p
    `;
    return rows[0] ?? null;
  }

  /**
   * Sets or clears a policy's full-time week (LEA-002, issue #118). Null
   * turns part-time proration off (FTE 1.0). Returns null when the policy is
   * not the current tenant's.
   */
  async updateLeavePolicyFullTimeHours(
    tx: TenantTx,
    id: string,
    fullTimeHoursPerWeek: number | null,
  ): Promise<LeavePolicyRow | null> {
    const rows = await tx<LeavePolicyRow[]>`
      UPDATE leave_policies
      SET full_time_hours_per_week = ${fullTimeHoursPerWeek}, updated_at = now()
      WHERE id = ${id} AND organization_id = ${tx.__tenantContext.organizationId}
      RETURNING ${tx.unsafe(POLICY_COLUMNS)}
    `;
    return rows[0] ?? null;
  }

  /**
   * Turns the carry-over cap, forfeit and expiry of a policy on or off
   * (LEA-002, #132). Returns null when the policy is not the current
   * tenant's.
   */
  async updateLeavePolicyCarryoverEnforced(
    tx: TenantTx,
    id: string,
    carryoverEnforced: boolean,
  ): Promise<LeavePolicyRow | null> {
    const rows = await tx<LeavePolicyRow[]>`
      UPDATE leave_policies
      SET carryover_enforced = ${carryoverEnforced}, updated_at = now()
      WHERE id = ${id} AND organization_id = ${tx.__tenantContext.organizationId}
      RETURNING ${tx.unsafe(POLICY_COLUMNS)}
    `;
    return rows[0] ?? null;
  }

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

  async calculateBalance(
    tx: TenantTx,
    employeeId: string,
  ): Promise<{
    currentBalance: number;
    totalAccrued: number;
    totalUsed: number;
    totalCarryover: number;
    totalAdjustments: number;
    totalExpired: number;
  }> {
    const entries = await this.getLedgerEntries(tx, employeeId);
    let totalAccrued = 0;
    let totalUsed = 0;
    let totalCarryover = 0;
    let totalAdjustments = 0;
    let totalExpired = 0;
    let currentBalance = 0;

    for (const e of entries) {
      currentBalance += e.amount;
      if (e.entryType === "accrual") totalAccrued += e.amount;
      else if (e.entryType === "usage") totalUsed += Math.abs(e.amount);
      else if (e.entryType === "carryover") totalCarryover += e.amount;
      else if (e.entryType === "adjustment" || e.entryType === "reversal")
        totalAdjustments += e.amount;
      else if (e.entryType === "forfeit" || e.entryType === "expiry")
        totalExpired -= e.amount;
    }

    return {
      currentBalance: Math.round(currentBalance * 100) / 100,
      totalAccrued: Math.round(totalAccrued * 100) / 100,
      totalUsed: Math.round(totalUsed * 100) / 100,
      totalCarryover: Math.round(totalCarryover * 100) / 100,
      totalAdjustments: Math.round(totalAdjustments * 100) / 100,
      totalExpired: Math.round(totalExpired * 100) / 100,
    };
  }

  async getLeaveRequests(
    tx: TenantTx,
    filters: {
      employeeId?: string | undefined;
      managerEmployeeId?: string | undefined;
      status?: string | undefined;
      year?: number | undefined;
    } = {},
  ): Promise<LeaveRequestRow[]> {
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
        AND (${filters.year ?? null}::int IS NULL OR EXTRACT(YEAR FROM r.start_date) = ${filters.year ?? null})
      ORDER BY r.start_date DESC, r.created_at DESC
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

  async approveLeaveRequest(
    tx: TenantTx,
    id: string,
    approverId: string,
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
    await this.appendLedgerEntry(tx, {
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
   * `today` is the business date of the cancellation in the employee's
   * location (or organization) time zone; a compensating reversal takes
   * effect on it. The decision reason is kept: who cancelled is in the
   * `leave.request.cancel` audit entry, and an approver's reason (for
   * example a LEA-004 self-approval) must survive cancellation.
   *
   * The row is locked first, so two cancellations at once cannot both
   * append a reversal. An expected refusal is a result, not a thrown
   * message, so callers never have to forward error text to a client.
   */
  async cancelLeaveRequest(
    tx: TenantTx,
    id: string,
    today: string,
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
      const reversal = await this.appendLedgerEntry(tx, {
        employeeId: req.employeeId,
        leaveTypeId: req.leaveTypeId,
        entryType: "reversal",
        amount: Math.abs(req.workingDays),
        sourceRef: id,
        note: `Compensating reversal for cancelled request ${req.startDate} to ${req.endDate}`,
        effectiveDate: today,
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

  // LEA-007: Blackout periods
  async createBlackoutPeriod(
    tx: TenantTx,
    data: {
      departmentId?: string | undefined;
      startDate: string;
      endDate: string;
      reason: string;
    },
  ): Promise<{
    id: string;
    organizationId: string;
    departmentId: string | null;
    startDate: string;
    endDate: string;
    reason: string;
    createdAt: Date;
  }> {
    const rows = await tx<
      {
        id: string;
        organizationId: string;
        departmentId: string | null;
        startDate: string;
        endDate: string;
        reason: string;
        createdAt: Date;
      }[]
    >`
      INSERT INTO blackout_periods (
        department_id, start_date, end_date, reason
      ) VALUES (
        ${data.departmentId ?? null},
        ${data.startDate},
        ${data.endDate},
        ${data.reason}
      )
      RETURNING id, organization_id as "organizationId", department_id as "departmentId",
                start_date::text as "startDate", end_date::text as "endDate",
                reason, created_at as "createdAt"
    `;
    return rows[0]!;
  }

  async listBlackoutPeriods(
    tx: TenantTx,
    departmentId?: string | undefined,
  ): Promise<
    {
      id: string;
      organizationId: string;
      departmentId: string | null;
      startDate: string;
      endDate: string;
      reason: string;
      createdAt: Date;
    }[]
  > {
    return tx<
      {
        id: string;
        organizationId: string;
        departmentId: string | null;
        startDate: string;
        endDate: string;
        reason: string;
        createdAt: Date;
      }[]
    >`
      SELECT id, organization_id as "organizationId", department_id as "departmentId",
             start_date::text as "startDate", end_date::text as "endDate",
             reason, created_at as "createdAt"
      FROM blackout_periods
      WHERE (${departmentId ?? null}::uuid IS NULL OR department_id IS NULL OR department_id = ${departmentId ?? null}::uuid)
      ORDER BY start_date ASC
    `;
  }

  /** One blackout of the current tenant (RLS-scoped), or null. */
  async findBlackoutPeriodById(
    tx: TenantTx,
    id: string,
  ): Promise<{
    id: string;
    departmentId: string | null;
    startDate: string;
    endDate: string;
  } | null> {
    const rows = await tx<
      {
        id: string;
        departmentId: string | null;
        startDate: string;
        endDate: string;
      }[]
    >`
      SELECT id, department_id as "departmentId",
             start_date::text as "startDate", end_date::text as "endDate"
      FROM blackout_periods
      WHERE id = ${id}
    `;
    return rows[0] ?? null;
  }

  /** Removes a blackout; returns false when the tenant has no such row. */
  async deleteBlackoutPeriod(tx: TenantTx, id: string): Promise<boolean> {
    const rows = await tx`
      DELETE FROM blackout_periods WHERE id = ${id} RETURNING id
    `;
    return rows.length > 0;
  }

  // LEA-008: Approval delegations
  async createApprovalDelegation(
    tx: TenantTx,
    data: {
      managerEmployeeId: string;
      delegateEmployeeId: string;
      startDate: string;
      endDate: string;
      reason?: string | undefined;
    },
  ): Promise<{
    id: string;
    organizationId: string;
    managerEmployeeId: string;
    delegateEmployeeId: string;
    startDate: string;
    endDate: string;
    reason: string | null;
    createdAt: Date;
  }> {
    const rows = await tx<
      {
        id: string;
        organizationId: string;
        managerEmployeeId: string;
        delegateEmployeeId: string;
        startDate: string;
        endDate: string;
        reason: string | null;
        createdAt: Date;
      }[]
    >`
      INSERT INTO approval_delegations (
        manager_employee_id, delegate_employee_id, start_date, end_date, reason
      ) VALUES (
        ${data.managerEmployeeId},
        ${data.delegateEmployeeId},
        ${data.startDate},
        ${data.endDate},
        ${data.reason ?? null}
      )
      RETURNING id, organization_id as "organizationId",
                manager_employee_id as "managerEmployeeId",
                delegate_employee_id as "delegateEmployeeId",
                start_date::text as "startDate", end_date::text as "endDate",
                reason, created_at as "createdAt"
    `;
    return rows[0]!;
  }

  /**
   * Approval delegations visible in `scope` (LEA-008). The scope is
   * explicit: `organization` lists every delegation of the tenant
   * (optionally those involving one employee), `participant` only those where
   * the employee is the manager or the delegate. There is no default, so a
   * missing employee can never widen a list to the whole organization.
   */
  async listApprovalDelegations(
    tx: TenantTx,
    scope:
      | { kind: "organization"; employeeId?: string | undefined }
      | { kind: "participant"; employeeId: string },
  ): Promise<
    {
      id: string;
      organizationId: string;
      managerEmployeeId: string;
      delegateEmployeeId: string;
      managerName?: string;
      delegateName?: string;
      startDate: string;
      endDate: string;
      reason: string | null;
      createdAt: Date;
    }[]
  > {
    const employeeId = scope.employeeId ?? null;
    return tx<
      {
        id: string;
        organizationId: string;
        managerEmployeeId: string;
        delegateEmployeeId: string;
        managerName: string;
        delegateName: string;
        startDate: string;
        endDate: string;
        reason: string | null;
        createdAt: Date;
      }[]
    >`
      SELECT ad.id, ad.organization_id as "organizationId",
             ad.manager_employee_id as "managerEmployeeId",
             ad.delegate_employee_id as "delegateEmployeeId",
             CONCAT(m.first_name, ' ', m.last_name) as "managerName",
             CONCAT(d.first_name, ' ', d.last_name) as "delegateName",
             ad.start_date::text as "startDate", ad.end_date::text as "endDate",
             ad.reason, ad.created_at as "createdAt"
      FROM approval_delegations ad
      JOIN employees m ON m.id = ad.manager_employee_id
      JOIN employees d ON d.id = ad.delegate_employee_id
      WHERE ((${scope.kind === "organization"} AND ${employeeId}::uuid IS NULL)
             OR ad.manager_employee_id = ${employeeId}::uuid
             OR ad.delegate_employee_id = ${employeeId}::uuid)
      ORDER BY ad.start_date DESC
    `;
  }

  /**
   * LEA-008: delegations naming `delegateEmployeeId` that are active on
   * `onDate`, with the delegating employee's current membership role. The
   * role is null without a linked user or membership, and also when the
   * delegator can no longer sign in (membership expired, TIM-008, or
   * termination effective in the organization's time zone, EMP-007: the
   * same liveness rule as `listOtherLeaveDeciderCandidates`). It is read at
   * decision time so callers can ignore a delegation whose manager no
   * longer approves.
   */
  async getActiveDelegationsForDelegate(
    tx: TenantTx,
    delegateEmployeeId: string,
    onDate: string,
  ): Promise<{ managerEmployeeId: string; managerRole: string | null }[]> {
    return tx<{ managerEmployeeId: string; managerRole: string | null }[]>`
      SELECT ad.manager_employee_id as "managerEmployeeId",
             CASE
               WHEN ms.access_expires_at IS NOT NULL
                    AND ms.access_expires_at <= now() THEN NULL
               WHEN m.status = 'terminated'
                    AND (m.termination_date IS NULL
                         OR m.termination_date
                            <= (now() AT TIME ZONE o.timezone)::date) THEN NULL
               ELSE ms.role
             END as "managerRole"
      FROM approval_delegations ad
      JOIN organizations o ON o.id = ad.organization_id
      LEFT JOIN employees m ON m.id = ad.manager_employee_id
      LEFT JOIN memberships ms
        ON ms.user_id = m.user_id
       AND ms.organization_id = ad.organization_id
      WHERE ad.delegate_employee_id = ${delegateEmployeeId}
        AND ad.start_date <= ${onDate}
        AND ad.end_date >= ${onDate}
    `;
  }

  /**
   * LEA-004 / LEA-008: members other than `excludeUserId` who can sign in
   * right now (membership not expired, TIM-008; termination not yet
   * effective, EMP-007: the conditions of `librehr_auth_membership`), with
   * whether each one is the requester's manager or an active delegate of
   * that manager on `onDate`, and that manager's role while they can still
   * sign in (`delegatorRole`). Roles and flags only, no personal data.
   */
  async listOtherLeaveDeciderCandidates(
    tx: TenantTx,
    input: {
      excludeUserId: string;
      managerEmployeeId: string | null;
      onDate: string;
    },
  ): Promise<LeaveDeciderCandidate[]> {
    const orgId = tx.__tenantContext.organizationId;
    const managerId = input.managerEmployeeId;
    return tx<LeaveDeciderCandidate[]>`
      SELECT m.user_id AS "userId", m.role,
             EXISTS (
               SELECT 1 FROM employees e
               WHERE e.id = ${managerId}::uuid AND e.user_id = m.user_id
             ) AS "isManager",
             EXISTS (
               SELECT 1 FROM approval_delegations ad
               JOIN employees d ON d.id = ad.delegate_employee_id
               WHERE ad.manager_employee_id = ${managerId}::uuid
                 AND d.user_id = m.user_id
                 AND ad.start_date <= ${input.onDate}
                 AND ad.end_date >= ${input.onDate}
             ) AS "isDelegate",
             (
               SELECT dm.role FROM employees de
               JOIN memberships dm
                 ON dm.user_id = de.user_id
                AND dm.organization_id = de.organization_id
               WHERE de.id = ${managerId}::uuid
                 AND (dm.access_expires_at IS NULL OR dm.access_expires_at > now())
                 AND NOT (
                   de.status = 'terminated'
                   AND (
                     de.termination_date IS NULL
                     OR de.termination_date <= (now() AT TIME ZONE o.timezone)::date
                   )
                 )
             ) AS "delegatorRole"
      FROM memberships m
      JOIN organizations o ON o.id = m.organization_id
      WHERE m.organization_id = ${orgId}
        AND m.user_id <> ${input.excludeUserId}
        AND (m.access_expires_at IS NULL OR m.access_expires_at > now())
        AND NOT EXISTS (
          SELECT 1 FROM employees e
          WHERE e.organization_id = m.organization_id
            AND e.user_id = m.user_id
            AND e.status = 'terminated'
            AND (
              e.termination_date IS NULL
              OR e.termination_date <= (now() AT TIME ZONE o.timezone)::date
            )
        )
    `;
  }
}
