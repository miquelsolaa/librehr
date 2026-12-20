// Why the API refused a leave request, as a timeOff message key (LEA-003,
// LEA-004, LEA-007). Unknown codes, 5xx and network errors keep the generic
// "try again" text: only these refusals are worth explaining.
import { problemOf } from "@/lib/problem";

const MESSAGE_BY_CODE = {
  COVERAGE_NOT_CONFIGURED: "coverageNotConfigured",
  COVERAGE_UNVERIFIABLE: "coverageUnverifiable",
  INSUFFICIENT_BALANCE: "requestInsufficientBalance",
  OVERLAPPING_REQUEST: "requestOverlap",
  ZERO_DAYS: "requestZeroDays",
  INVALID_DATES: "requestInvalidDates",
  HALF_DAYS_NOT_ALLOWED: "requestHalfDaysNotAllowed",
  HOLIDAY_CALENDAR_MISSING: "requestHolidayCalendarMissing",
} as const;

export type LeaveSubmitErrorKey =
  (typeof MESSAGE_BY_CODE)[keyof typeof MESSAGE_BY_CODE] | "requestFailed";

export function leaveSubmitErrorKey(err: unknown): LeaveSubmitErrorKey {
  const code = problemOf(err)?.code;
  if (typeof code === "string" && Object.hasOwn(MESSAGE_BY_CODE, code)) {
    return MESSAGE_BY_CODE[code as keyof typeof MESSAGE_BY_CODE];
  }
  return "requestFailed";
}
