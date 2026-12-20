// Orchestration of POST /leave/requests inside the tenant transaction (LEA-003,
// LEA-004, LEA-007); the route keeps HTTP parsing and error mapping.
import type { Context } from "hono";
import type { AuthUser, CreateLeaveRequest } from "@librehr/contracts";
import {
  validateLeaveRequest,
  calculateWorkingDays,
  chargeableLeaveDays,
  availableAfterPending,
} from "@librehr/core";
import {
  type TenantTx,
  LeaveRepository,
  EmployeeRepository,
} from "@librehr/db";
import { can } from "../policies/can.js";
import { checkLeaveCoverage } from "../lib/leave-coverage.js";
import { leaveSubmissionError } from "./leave-submission-error.js";
import { allowsNegativeBalance } from "./leave-balance-check.js";
import { resolveLeaveHolidays } from "./leave-holidays.js";
import { completeLeaveSubmission } from "./leave-submission-effects.js";

/** Longest leave request, in calendar years between its first and last day. */
const MAX_REQUEST_SPAN_YEARS = 10;

/**
 * Validation and persistence of one leave request submission, run inside the
 * caller's tenant transaction. The order of statements is load-bearing: the
 * per-employee advisory lock is taken before any read the checks rely on
 * (LEA-004), and the insert follows every check.
 */
export async function submitLeaveRequest(
  tx: TenantTx,
  input: {
    c: Context;
    user: AuthUser;
    reqData: CreateLeaveRequest;
    appUrl: string | undefined;
  },
) {
  const { c, user, reqData } = input;
  const leaveRepo = new LeaveRepository();
  const employeeRepo = new EmployeeRepository();
  let employeeId = reqData.employeeId;
  const currentEmp = await employeeRepo.findByUserId(tx, user.id);

  if (!employeeId) {
    if (!currentEmp) {
      throw leaveSubmissionError({ error: "NO_EMPLOYEE_PROFILE" });
    }
    employeeId = currentEmp.id;
  } else if (!currentEmp || currentEmp.id !== employeeId) {
    // Submitting on behalf of another employee requires HR admin permission (LEA-010)
    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "employee.write",
    );
    if (!allowed) {
      throw leaveSubmissionError({ error: "FORBIDDEN" });
    }
  }

  const targetEmp = await employeeRepo.findById(tx, employeeId);
  if (!targetEmp) {
    throw leaveSubmissionError({ error: "TARGET_EMPLOYEE_NOT_FOUND" });
  }

  // One submission per employee at a time: everything read below
  // (requests, ledger) stays true until this request is inserted.
  await leaveRepo.lockEmployeeRequests(tx, employeeId);

  // The leave type must belong to this tenant: its ledger entries
  // reference it (LEA-005, same-tenant foreign key since 0033). Its flags
  // decide how days are counted, whether half days are allowed and whether
  // it needs approval (LEA-001).
  const leaveType = await leaveRepo.findLeaveTypeById(tx, reqData.leaveTypeId);
  if (!leaveType) {
    throw leaveSubmissionError({
      error: "LEAVE_TYPE_NOT_FOUND",
      message: "Unknown leave type",
    });
  }

  // Holidays of every year the request touches (LEA-003): a December
  // to January request must not count 1 and 6 January as working days.
  const startYear = Number(reqData.startDate.slice(0, 4));
  const endYear = Number(reqData.endDate.slice(0, 4));
  // Holidays are resolved per year, so an absurd span is refused up front.
  if (endYear - startYear > MAX_REQUEST_SPAN_YEARS) {
    throw leaveSubmissionError({
      error: "INVALID_DATES",
      message: "Invalid date range",
    });
  }
  // A year without a calendar falls back to the statutory one; a year that
  // has neither is refused rather than charged (finding 21). Calendar-day
  // types charge holidays anyway, so they need no calendar.
  const holidays = await resolveLeaveHolidays(tx, {
    locationId: targetEmp.locationId,
    firstYear: startYear,
    lastYear: endYear,
  });
  if (leaveType.countsWorkingDays && holidays.uncoveredYears.length > 0) {
    throw leaveSubmissionError({
      error: "HOLIDAY_CALENDAR_MISSING",
      message: `No public holiday calendar is set up for ${holidays.uncoveredYears.join(", ")}; HR must add one before leave can be booked`,
    });
  }
  const holidaysSet = holidays.dates;

  // Working days (coverage, LEA-007) and the days charged, which are
  // calendar days for a type that does not count working days.
  let workingDaysCalc;
  let chargedDays: number;
  try {
    const range = {
      startDate: reqData.startDate,
      endDate: reqData.endDate,
      halfDayStart: reqData.halfDayStart,
      halfDayEnd: reqData.halfDayEnd,
      holidays: holidaysSet,
    };
    workingDaysCalc = calculateWorkingDays(range);
    chargedDays = chargeableLeaveDays({
      ...range,
      countsWorkingDays: leaveType.countsWorkingDays,
    }).totalWorkingDays;
  } catch {
    // Inverted or impossible dates (e.g. 2027-02-30). The thrown text
    // echoes input and internals, so the client gets a fixed detail.
    throw leaveSubmissionError({
      error: "INVALID_DATES",
      message: "Invalid date range",
    });
  }

  if (chargedDays <= 0) {
    throw leaveSubmissionError({
      error: "ZERO_DAYS",
      message: "The requested period contains 0 working days",
    });
  }

  // Blackouts and coverage across primary and secondary departments
  // (LEA-007, ORG-007).
  const coverageFailure = await checkLeaveCoverage(tx, {
    employeeId,
    primaryDepartmentId: targetEmp.departmentId,
    startDate: reqData.startDate,
    endDate: reqData.endDate,
    halfDayStart: reqData.halfDayStart,
    halfDayEnd: reqData.halfDayEnd,
    workingDays: workingDaysCalc.breakdown.workingDays,
  });
  if (coverageFailure) throw leaveSubmissionError(coverageFailure);

  // Validate request against existing requests and ledger
  const ledgerRows = await leaveRepo.getLedgerEntries(tx, employeeId);
  // LEA-005 / LEA-004: only leave types the employee has a policy for
  // are balance-limited. Such a request draws on its own type's
  // balance plus any legacy unassigned balance not spent by other
  // limited types. Sick leave and statutory permits never are.
  const limitedTypeIds = await leaveRepo.listPolicyLeaveTypeIds(tx, employeeId);
  const allowNegative = await allowsNegativeBalance(c, tx, {
    employeeId,
    locationId: targetEmp.locationId,
    leaveTypeId: reqData.leaveTypeId,
    limitedTypeIds,
  });
  const existingReqs = await leaveRepo.getLeaveRequests(tx, {
    employeeId,
  });

  const validation = validateLeaveRequest({
    proposal: {
      startDate: reqData.startDate,
      endDate: reqData.endDate,
      halfDayStart: reqData.halfDayStart,
      halfDayEnd: reqData.halfDayEnd,
    },
    ledgerEntries: ledgerRows.map((r) => ({
      id: r.id,
      employeeId: r.employeeId,
      entryType: r.entryType as
        | "accrual"
        | "usage"
        | "adjustment"
        | "carryover"
        | "forfeit"
        | "expiry"
        | "reversal",
      amount: r.amount,
      unit: (r.unit as "days" | "hours") ?? "days",
      effectiveDate: r.effectiveDate,
      createdAt: r.createdAt.toISOString(),
    })),
    existingRequests: existingReqs.map((r) => ({
      id: r.id,
      startDate: r.startDate,
      endDate: r.endDate,
      status: r.status as "pending" | "approved" | "rejected" | "cancelled",
    })),
    holidays: holidaysSet,
    // Pending requests reserve their days (LEA-004), so splitting an
    // absence into several requests cannot overdraw the balance.
    availableBalance: availableAfterPending(
      ledgerRows,
      existingReqs,
      reqData.leaveTypeId,
      limitedTypeIds,
    ),
    allowNegativeBalance: allowNegative,
    countsWorkingDays: leaveType.countsWorkingDays,
    halfDaysAllowed: leaveType.halfDaysAllowed,
  });

  if (!validation.valid) {
    throw leaveSubmissionError({
      error: validation.reason,
      message: validation.message,
    });
  }

  // Insert leave request
  const newReq = await leaveRepo.createLeaveRequest(tx, {
    employeeId,
    leaveTypeId: reqData.leaveTypeId,
    startDate: reqData.startDate,
    endDate: reqData.endDate,
    halfDayStart: reqData.halfDayStart,
    halfDayEnd: reqData.halfDayEnd,
    workingDays: chargedDays,
    notes: reqData.notes ?? null,
  });

  const request = await completeLeaveSubmission(tx, {
    c,
    user,
    request: newReq,
    employee: targetEmp,
    requiresApproval: leaveType.requiresApproval,
    holidaySource: holidays.source,
    appUrl: input.appUrl,
  });
  return { request, employee: targetEmp };
}
