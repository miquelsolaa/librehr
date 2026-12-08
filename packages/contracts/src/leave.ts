import { z } from "zod";
import { endOnOrAfterStart, optionalFilter } from "./common.js";

export const LeaveTypeSchema = z.object({
  id: z.guid(),
  name: z.string(),
  code: z.string(),
  isPaid: z.boolean(),
  requiresApproval: z.boolean(),
  requiresAttachment: z.boolean().default(false),
  legalReference: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  halfDaysAllowed: z.boolean(),
  countsWorkingDays: z.boolean(),
  color: z.string(),
});
export type LeaveType = z.infer<typeof LeaveTypeSchema>;

export const CreateLeaveTypeRequestSchema = z.object({
  name: z.string().min(1, "Name is required"),
  code: z.string().min(1, "Code is required"),
  isPaid: z.boolean().default(true),
  requiresApproval: z.boolean().default(true),
  requiresAttachment: z.boolean().default(false),
  legalReference: z.string().optional(),
  description: z.string().optional(),
  halfDaysAllowed: z.boolean().default(true),
  countsWorkingDays: z.boolean().default(true),
  color: z.string().default("#3b82f6"),
});
export type CreateLeaveTypeRequest = z.infer<
  typeof CreateLeaveTypeRequestSchema
>;

export const LeavePolicySchema = z.object({
  id: z.guid(),
  leaveTypeId: z.guid(),
  name: z.string(),
  annualAllowanceDays: z.number(),
  accrualMethod: z.enum(["upfront", "monthly", "daily"]),
  carryoverMaxDays: z.number(),
  carryoverExpiryMonths: z.number(),
  allowNegativeBalance: z.boolean(),
  /**
   * LEA-002 (#118): the full-time week of the collective agreement. When set,
   * accrual is prorated by `working_hours_per_week / fullTimeHoursPerWeek`
   * (capped at 1). Null (the default) keeps FTE 1.0, which statutory
   * vacation requires (ET art. 12.4.d).
   */
  fullTimeHoursPerWeek: z.number().nullable(),
  /**
   * LEA-002 (#132): when true, the year-end close caps carry-over at
   * `carryoverMaxDays`, forfeits the rest and expires carried days after
   * `carryoverExpiryMonths`, except for employees with leave protected by
   * ET art. 38.3. False (the default): the whole balance is carried over and
   * nothing is lost.
   */
  carryoverEnforced: z.boolean(),
});
export type LeavePolicy = z.infer<typeof LeavePolicySchema>;

/**
 * Hours of a full-time week: positive, cents of an hour, at most 40 (the
 * maximum ordinary full-time week, ET art. 34.1), so a contract on the
 * default 40 h is never prorated down.
 */
const FullTimeHoursSchema = z
  .number()
  .positive("Must be greater than 0")
  .max(40, "Must be at most 40 hours (ET art. 34.1)")
  .multipleOf(0.01)
  .nullable();

export const CreateLeavePolicyRequestSchema = z.object({
  leaveTypeId: z.guid(),
  name: z.string().trim().min(1, "Name is required").max(200),
  annualAllowanceDays: z.number().min(0).max(999.99),
  accrualMethod: z.enum(["upfront", "monthly", "daily"]),
  carryoverMaxDays: z.number().min(0).max(999.99).optional(),
  carryoverExpiryMonths: z.number().int().min(0).max(24).optional(),
  allowNegativeBalance: z.boolean().optional(),
  fullTimeHoursPerWeek: FullTimeHoursSchema.default(null),
  carryoverEnforced: z.boolean().default(false),
});
export type CreateLeavePolicyRequest = z.input<
  typeof CreateLeavePolicyRequestSchema
>;

export const UpdateLeavePolicyRequestSchema = z
  .strictObject({
    /** Null turns part-time proration off (FTE 1.0). */
    fullTimeHoursPerWeek: FullTimeHoursSchema.optional(),
    /** Opt in to (or out of) the carry-over cap, forfeit and expiry. */
    carryoverEnforced: z.boolean().optional(),
  })
  .refine(
    (b) =>
      b.fullTimeHoursPerWeek !== undefined || b.carryoverEnforced !== undefined,
    { message: "Nothing to update" },
  );
export type UpdateLeavePolicyRequest = z.infer<
  typeof UpdateLeavePolicyRequestSchema
>;

export const LeaveLedgerEntrySchema = z.object({
  id: z.guid(),
  employeeId: z.guid(),
  /**
   * LEA-005: the leave type the entry counts toward. Null for legacy entries
   * written before balances were kept per type ("unassigned").
   */
  leaveTypeId: z.guid().nullable().optional(),
  entryType: z.string(),
  amount: z.number(),
  unit: z.string(),
  sourceRef: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  effectiveDate: z.string(),
  createdAt: z.string().datetime(),
  /**
   * Balance of the entry's own leave type (or of the unassigned bucket) once
   * this entry is applied. Present in the balance history.
   */
  balanceAfter: z.number().optional(),
});
export type LeaveLedgerEntry = z.infer<typeof LeaveLedgerEntrySchema>;

/**
 * LEA-005: the balance of one leave type. `leaveTypeId` null is the
 * unassigned bucket: legacy entries with no recorded leave type. They are
 * never added to a type's balance; a positive unassigned balance can still
 * back requests of any entitled type until HR re-books it.
 */
export const LeaveTypeBalanceSchema = z.object({
  leaveTypeId: z.guid().nullable(),
  leaveTypeName: z.string().nullable(),
  leaveTypeCode: z.string().nullable(),
  leaveTypeColor: z.string().nullable(),
  /**
   * True when the employee has a policy for this leave type: an entitlement
   * whose balance limits requests. Other types (sick leave, statutory
   * permits) only record the days taken, so their balance is not meaningful.
   */
  entitled: z.boolean(),
  currentBalance: z.number(),
  totalAccrued: z.number(),
  totalUsed: z.number(),
  totalCarryover: z.number(),
  totalAdjustments: z.number(),
  /** Forfeited at year end or expired carry-over, positive (LEA-002). */
  totalExpired: z.number(),
});
export type LeaveTypeBalance = z.infer<typeof LeaveTypeBalanceSchema>;

export const LeaveBalanceSummarySchema = z.object({
  /**
   * Sum over every leave type (kept for older clients). Prefer `byType`: a
   * total across leave types is not a balance anyone can take.
   */
  currentBalance: z.number(),
  totalAccrued: z.number(),
  totalUsed: z.number(),
  totalCarryover: z.number(),
  totalAdjustments: z.number(),
  /** Forfeited at year end or expired carry-over, positive (LEA-002). */
  totalExpired: z.number(),
  /** One balance per leave type with entries; unassigned (null) last. */
  byType: z.array(LeaveTypeBalanceSchema),
  entries: z.array(LeaveLedgerEntrySchema),
});
export type LeaveBalanceSummary = z.infer<typeof LeaveBalanceSummarySchema>;

export const LeaveRequestStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "cancelled",
]);
export type LeaveRequestStatus = z.infer<typeof LeaveRequestStatusSchema>;

export const LeaveBalanceQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
});
export type LeaveBalanceQuery = z.infer<typeof LeaveBalanceQuerySchema>;

export const ListLeaveRequestsQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
  status: optionalFilter(LeaveRequestStatusSchema),
  year: optionalFilter(z.coerce.number().int().min(2000).max(2100)),
});
export type ListLeaveRequestsQuery = z.infer<
  typeof ListLeaveRequestsQuerySchema
>;

export const ListBlackoutPeriodsQuerySchema = z.object({
  departmentId: optionalFilter(z.guid()),
});
export type ListBlackoutPeriodsQuery = z.infer<
  typeof ListBlackoutPeriodsQuerySchema
>;

export const ListDelegationsQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
});
export type ListDelegationsQuery = z.infer<typeof ListDelegationsQuerySchema>;

export const LeaveRequestSchema = z.object({
  id: z.guid(),
  employeeId: z.guid(),
  employeeName: z.string().optional(),
  leaveTypeId: z.guid(),
  leaveTypeName: z.string().optional(),
  leaveTypeCode: z.string().optional(),
  leaveTypeColor: z.string().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  halfDayStart: z.boolean(),
  halfDayEnd: z.boolean(),
  workingDays: z.number(),
  status: LeaveRequestStatusSchema,
  notes: z.string().nullable().optional(),
  approverId: z.guid().nullable().optional(),
  approverName: z.string().nullable().optional(),
  decidedAt: z.string().datetime().nullable().optional(),
  decisionReason: z.string().nullable().optional(),
  createdAt: z.string().datetime(),
});
export type LeaveRequest = z.infer<typeof LeaveRequestSchema>;

/**
 * PRIV-8 (D-17): a leave note is a short reason for the approver. Medical
 * details do not belong in it (COMPLIANCE.md section 2), so the length is
 * capped at the boundary. Counted in UTF-16 code units, as `.length` does.
 */
export const LEAVE_NOTES_MAX_LENGTH = 500;

export const CreateLeaveRequestSchema = z.object({
  employeeId: z.guid().optional(), // HR can specify on behalf (LEA-010)
  leaveTypeId: z.guid(),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Format must be YYYY-MM-DD"),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Format must be YYYY-MM-DD"),
  halfDayStart: z.boolean().default(false),
  halfDayEnd: z.boolean().default(false),
  notes: z.string().max(LEAVE_NOTES_MAX_LENGTH).optional(),
});
export type CreateLeaveRequest = z.infer<typeof CreateLeaveRequestSchema>;

/** Longest approver comment: a note to a person, not a document. */
export const DECISION_REASON_MAX_LENGTH = 1000;

/**
 * LEA-004: whether a decision carries a reason (non-empty once trimmed), as
 * a self-approval requires.
 *
 * @example
 * hasDecisionReason("  "); // false
 */
export function hasDecisionReason(reason: string | undefined): boolean {
  return (reason ?? "").trim().length > 0;
}

/**
 * LEA-004: `reason` is optional, except when approving your own request as
 * its only possible approver: then `hasDecisionReason` must hold (400
 * `SELF_APPROVAL_REASON_REQUIRED`). Rejecting your own request is never
 * allowed (403 `SELF_APPROVAL_FORBIDDEN`).
 */
export const DecideLeaveRequestSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().max(DECISION_REASON_MAX_LENGTH).optional(),
});
export type DecideLeaveRequest = z.infer<typeof DecideLeaveRequestSchema>;

export const AdjustBalanceRequestSchema = z.object({
  employeeId: z.guid(),
  /**
   * LEA-005: the leave type whose balance is adjusted. Required: null books
   * the adjustment to the unassigned (legacy) bucket, which is only useful
   * to re-book legacy balances onto a leave type.
   */
  leaveTypeId: z.guid().nullable(),
  amount: z.number(),
  note: z.string().min(3, "Mandatory reason for audit trail is required"),
  effectiveDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
export type AdjustBalanceRequest = z.infer<typeof AdjustBalanceRequestSchema>;

export const HolidaySchema = z.object({
  id: z.guid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string(),
  scope: z.string(),
});
export type Holiday = z.infer<typeof HolidaySchema>;

export const ListHolidaysQuerySchema = z.object({
  locationId: z.guid(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});
export type ListHolidaysQuery = z.infer<typeof ListHolidaysQuerySchema>;

export const TeamAbsencesQuerySchema = z.object({
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /**
   * ORG-007: absences of people whose primary department is this one, or
   * whose secondary membership in it overlaps the absence.
   */
  departmentId: z.guid().optional(),
  /** ORG-007: absences of members of this group, as above. */
  groupId: z.guid().optional(),
});
export type TeamAbsencesQuery = z.infer<typeof TeamAbsencesQuerySchema>;

export const CreateHolidayRequestSchema = z.object({
  locationId: z.guid(),
  year: z.number().int().min(2000).max(2100).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(1).max(100),
  scope: z.enum(["national", "regional", "local", "company"]).default("local"),
});
export type CreateHolidayRequest = z.infer<typeof CreateHolidayRequestSchema>;

export const SeedStatutoryHolidaysRequestSchema = z.object({
  locationId: z.guid(),
  year: z.number().int().min(2000).max(2100),
  region: z.string().optional(),
  city: z.string().optional(),
});
export type SeedStatutoryHolidaysRequest = z.infer<
  typeof SeedStatutoryHolidaysRequestSchema
>;

export const TeamAbsenceSchema = z.object({
  requestId: z.guid(),
  employeeId: z.guid(),
  employeeName: z.string(),
  departmentId: z.guid().nullable().optional(),
  departmentName: z.string().nullable().optional(),
  startDate: z.string(),
  endDate: z.string(),
  halfDayStart: z.boolean(),
  halfDayEnd: z.boolean(),
  leaveTypeCode: z.string(),
  leaveTypeName: z.string(),
  status: z.string(),
});
export type TeamAbsence = z.infer<typeof TeamAbsenceSchema>;

// LEA-007: Blackout Periods
export const BlackoutPeriodSchema = z.object({
  id: z.guid(),
  departmentId: z.guid().nullable().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string(),
  createdAt: z.string(),
});
export type BlackoutPeriod = z.infer<typeof BlackoutPeriodSchema>;

/**
 * Without `departmentId` the blackout is org-wide and needs `org.write`; a
 * department blackout may also be managed by that department's lead when
 * they approve leave for others.
 */
export const CreateBlackoutPeriodSchema = z
  .object({
    departmentId: z.guid().optional(),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD"),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD"),
    reason: z.string().min(3, "Reason is mandatory"),
  })
  .refine(...endOnOrAfterStart);
export type CreateBlackoutPeriod = z.infer<typeof CreateBlackoutPeriodSchema>;

// LEA-008: Approval Delegations
export const ApprovalDelegationSchema = z.object({
  id: z.guid(),
  managerEmployeeId: z.guid(),
  delegateEmployeeId: z.guid(),
  managerName: z.string().optional(),
  delegateName: z.string().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type ApprovalDelegation = z.infer<typeof ApprovalDelegationSchema>;

export const CreateApprovalDelegationSchema = z
  .object({
    delegateEmployeeId: z.guid(),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD"),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD"),
    reason: z.string().optional(),
  })
  .refine(...endOnOrAfterStart);
export type CreateApprovalDelegation = z.infer<
  typeof CreateApprovalDelegationSchema
>;
