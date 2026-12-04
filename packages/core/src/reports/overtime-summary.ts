import type { DayTimesheetSummary } from "../time/timesheet-calculator.js";

/** Worked against expected time of one employee over a period. */
export interface EmployeeOvertime {
  workedMinutes: number;
  expectedMinutes: number;
  /** Worked minus expected; negative when short of the schedule. */
  balanceMinutes: number;
  /** Positive part of the balance. */
  overtimeMinutes: number;
  /** Negative part of the balance, as a positive number. */
  undertimeMinutes: number;
}

/**
 * Balances a period timesheet (TIM-004) against the schedule, net over the
 * period, after taking out time not owed: `daysOff` maps a date to the
 * fraction of the day off (1 for a holiday or a full absence day, 0.5 for a
 * half day), which removes that share of the day's expected hours. Work on a
 * day off still counts as worked.
 *
 * @example
 * periodOvertime(
 *   [{ date: "2026-03-02", totalWorkedMinutes: 300, expectedHours: 8 }],
 *   new Map([["2026-03-02", 0.5]]),
 * ); // => { workedMinutes: 300, expectedMinutes: 240, balanceMinutes: 60, overtimeMinutes: 60, undertimeMinutes: 0 }
 */
export function periodOvertime(
  days: readonly Pick<
    DayTimesheetSummary,
    "date" | "totalWorkedMinutes" | "expectedHours"
  >[],
  daysOff: ReadonlyMap<string, number> = new Map(),
): EmployeeOvertime {
  let workedMinutes = 0;
  let expectedMinutes = 0;
  for (const day of days) {
    const off = Math.min(1, Math.max(0, daysOff.get(day.date) ?? 0));
    workedMinutes += day.totalWorkedMinutes;
    expectedMinutes += Math.round(day.expectedHours * 60 * (1 - off));
  }
  const balanceMinutes = workedMinutes - expectedMinutes;
  return {
    workedMinutes,
    expectedMinutes,
    balanceMinutes,
    overtimeMinutes: Math.max(0, balanceMinutes),
    undertimeMinutes: Math.max(0, -balanceMinutes),
  };
}

export interface OvertimeSummary {
  employees: number;
  /** Employees with an employed day and no schedule: not balanced. */
  employeesWithoutSchedule: number;
  employeesWithOvertime: number;
  workedMinutes: number;
  expectedMinutes: number;
  overtimeMinutes: number;
  undertimeMinutes: number;
}

/**
 * Totals per-employee balances (RPT-001). Overtime and undertime are summed
 * per employee, so one person's overtime never offsets another's undertime.
 * `null` is an employee whose timesheet could not be balanced.
 *
 * @example
 * summarizeOvertime([null, periodOvertime([])]).employeesWithoutSchedule; // => 1
 */
export function summarizeOvertime(
  employees: readonly (EmployeeOvertime | null)[],
): OvertimeSummary {
  const summary: OvertimeSummary = {
    employees: employees.length,
    employeesWithoutSchedule: 0,
    employeesWithOvertime: 0,
    workedMinutes: 0,
    expectedMinutes: 0,
    overtimeMinutes: 0,
    undertimeMinutes: 0,
  };
  for (const item of employees) {
    if (!item) {
      summary.employeesWithoutSchedule += 1;
      continue;
    }
    if (item.overtimeMinutes > 0) summary.employeesWithOvertime += 1;
    summary.workedMinutes += item.workedMinutes;
    summary.expectedMinutes += item.expectedMinutes;
    summary.overtimeMinutes += item.overtimeMinutes;
    summary.undertimeMinutes += item.undertimeMinutes;
  }
  return summary;
}
