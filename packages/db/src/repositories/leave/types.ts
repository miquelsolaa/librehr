// Row and result types shared by the parts of the leave repository.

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
