import { chargeableLeaveDays } from "./leave-days.js";
import type { LeaveLedgerEntry } from "./ledger.js";
import { foldLedgerToBalance } from "./ledger.js";

export interface ExistingRequest {
  id: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  status: "pending" | "approved" | "rejected" | "cancelled";
}

export interface LeaveRequestProposal {
  startDate: string;
  endDate: string;
  halfDayStart?: boolean | undefined;
  halfDayEnd?: boolean | undefined;
}

export interface LeaveValidationOptions {
  proposal: LeaveRequestProposal;
  ledgerEntries: readonly LeaveLedgerEntry[];
  existingRequests: readonly ExistingRequest[];
  holidays?: ReadonlySet<string> | undefined;
  allowNegativeBalance?: boolean | undefined;
  /**
   * Balance the request may draw on, when it is not the plain sum of
   * `ledgerEntries` (LEA-005: per leave type, see `availableForLeaveType`).
   */
  availableBalance?: number | undefined;
  /** The leave type's `countsWorkingDays` flag; defaults to true. */
  countsWorkingDays?: boolean | undefined;
  /** The leave type's `halfDaysAllowed` flag; defaults to true. */
  halfDaysAllowed?: boolean | undefined;
}

export interface ValidationSuccess {
  valid: true;
  requiredDays: number;
  remainingBalanceAfter: number;
}

export interface ValidationFailure {
  valid: false;
  reason:
    | "INVALID_DATES"
    | "HALF_DAYS_NOT_ALLOWED"
    | "INSUFFICIENT_BALANCE"
    | "OVERLAPPING_REQUEST";
  message: string;
}

export type LeaveValidationResult = ValidationSuccess | ValidationFailure;

export function validateLeaveRequest(
  options: LeaveValidationOptions,
): LeaveValidationResult {
  const {
    proposal,
    ledgerEntries,
    existingRequests,
    holidays,
    allowNegativeBalance,
    availableBalance,
    countsWorkingDays,
    halfDaysAllowed,
  } = options;

  if (proposal.startDate > proposal.endDate) {
    return {
      valid: false,
      reason: "INVALID_DATES",
      message: `Start date ${proposal.startDate} must be on or before end date ${proposal.endDate}`,
    };
  }

  if (
    halfDaysAllowed === false &&
    (proposal.halfDayStart === true || proposal.halfDayEnd === true)
  ) {
    return {
      valid: false,
      reason: "HALF_DAYS_NOT_ALLOWED",
      message: "This leave type can only be taken in whole days",
    };
  }

  // Check overlap with active existing requests
  const activeExisting = existingRequests.filter(
    (req) => req.status === "approved" || req.status === "pending",
  );

  for (const req of activeExisting) {
    // Two intervals [s1, e1] and [s2, e2] overlap if s1 <= e2 and s2 <= e1
    if (
      proposal.startDate <= req.endDate &&
      req.startDate <= proposal.endDate
    ) {
      return {
        valid: false,
        reason: "OVERLAPPING_REQUEST",
        message: `Requested dates overlap with an existing ${req.status} request from ${req.startDate} to ${req.endDate}`,
      };
    }
  }

  // Days charged: working days, or calendar days for such a leave type.
  const calculation = chargeableLeaveDays({
    startDate: proposal.startDate,
    endDate: proposal.endDate,
    holidays,
    halfDayStart: proposal.halfDayStart,
    halfDayEnd: proposal.halfDayEnd,
    countsWorkingDays,
  });

  const requiredDays = calculation.totalWorkingDays;
  const currentBalance = availableBalance ?? foldLedgerToBalance(ledgerEntries);
  const remainingBalanceAfter =
    Math.round((currentBalance - requiredDays) * 100) / 100;

  if (remainingBalanceAfter < 0 && !allowNegativeBalance) {
    return {
      valid: false,
      reason: "INSUFFICIENT_BALANCE",
      message: `Insufficient leave balance: requires ${requiredDays} days, but available balance is ${currentBalance} days`,
    };
  }

  return {
    valid: true,
    requiredDays,
    remainingBalanceAfter,
  };
}
