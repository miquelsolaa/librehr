import { isoDayOfWeek } from "../calendar/business-date.js";
import type { WorkSession } from "./fold-sessions.js";
import type { ScheduleRule } from "./schedules.js";

/**
 * Why a day needs review (TIM-003, TIM-004, TIM-005):
 * - `missing_clock_out`: a session of the day, or one still open from an
 *   earlier day, has no clock-out.
 * - `unmatched_clock_out`: a clock-out on the day closed no session.
 * - `insufficient_rest`: work on the day started less than the minimum daily
 *   rest (the schedule's, else the organization policy's) after the previous
 *   workday ended (ET art. 34.3).
 */
export type TimesheetAnomaly =
  "missing_clock_out" | "unmatched_clock_out" | "insufficient_rest";

export const TIMESHEET_ANOMALIES: readonly TimesheetAnomaly[] = [
  "missing_clock_out",
  "unmatched_clock_out",
  "insufficient_rest",
];

export interface DayTimesheetSummary {
  date: string; // YYYY-MM-DD
  dayOfWeek: number; // 1-7
  sessions: WorkSession[];
  totalWorkedMinutes: number;
  totalBreakMinutes: number;
  expectedHours: number;
  overtimeMinutes: number; // positive = overtime, negative = undertime
  /** True when `anomalies` is not empty. */
  hasAnomaly: boolean;
  /** Each kind once, in {@link TIMESHEET_ANOMALIES} order. */
  anomalies: TimesheetAnomaly[];
}

export interface PeriodTimesheetSummary {
  days: DayTimesheetSummary[];
  totalWorkedMinutes: number;
  totalBreakMinutes: number;
  totalExpectedHours: number;
  totalOvertimeMinutes: number;
}

/**
 * Aggregates folded sessions and matches them against daily schedule rules.
 * A day misses a clock-out when one of its sessions has none, or when
 * `openSessionCarriedOver` says a session opened earlier is still open;
 * `otherAnomalies` adds what only the period can tell (rest, unmatched
 * clock-outs).
 */
export function calculateDailyTimesheet(
  date: string,
  sessions: WorkSession[],
  scheduleRule?: ScheduleRule,
  options: {
    openSessionCarriedOver?: boolean;
    otherAnomalies?: readonly TimesheetAnomaly[];
  } = {},
): DayTimesheetSummary {
  const dayOfWeek = isoDayOfWeek(date);
  let totalWorkedMinutes = 0;
  let totalBreakMinutes = 0;
  const found = new Set<TimesheetAnomaly>(options.otherAnomalies);
  // A session still open from an earlier day leaves this day unresolved.
  if (options.openSessionCarriedOver === true) found.add("missing_clock_out");

  for (const s of sessions) {
    // Open, or closed only by a later clock-in: the clock-out is missing.
    if (s.isOpen || !s.clockOut) found.add("missing_clock_out");
    totalWorkedMinutes += s.netWorkedDurationMinutes;
    totalBreakMinutes += s.totalBreakMinutes;
  }

  if (!scheduleRule) throw new Error("Schedule rule is required");
  const expectedHours = scheduleRule.expectedHours;
  const expectedMinutes = Math.round(expectedHours * 60);
  const overtimeMinutes = totalWorkedMinutes - expectedMinutes;

  return {
    date,
    dayOfWeek,
    sessions,
    totalWorkedMinutes,
    totalBreakMinutes,
    expectedHours,
    overtimeMinutes,
    hasAnomaly: found.size > 0,
    anomalies: TIMESHEET_ANOMALIES.filter((kind) => found.has(kind)),
  };
}

/**
 * Summarizes timesheet data for a pay period or calendar month.
 */
export function calculatePeriodTimesheet(
  dailySummaries: DayTimesheetSummary[],
): PeriodTimesheetSummary {
  let totalWorkedMinutes = 0;
  let totalBreakMinutes = 0;
  let totalExpectedHours = 0;
  let totalOvertimeMinutes = 0;

  for (const day of dailySummaries) {
    totalWorkedMinutes += day.totalWorkedMinutes;
    totalBreakMinutes += day.totalBreakMinutes;
    totalExpectedHours += day.expectedHours;
    totalOvertimeMinutes += day.overtimeMinutes;
  }

  return {
    days: dailySummaries,
    totalWorkedMinutes,
    totalBreakMinutes,
    totalExpectedHours,
    totalOvertimeMinutes,
  };
}
