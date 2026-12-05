import { calculateWorkingDays } from "../calendar/working-days.js";
import {
  isEmployedOn,
  type EmploymentPeriod,
} from "../time/employment-periods.js";

export interface PlannedDaysInput {
  startDate: string;
  endDate: string;
  /** Holidays of the employee's location calendar (LEA-003). */
  holidays?: ReadonlySet<string> | readonly string[] | undefined;
  /** Null: employment unknown (legacy data), employed every day. */
  employmentPeriods: readonly EmploymentPeriod[] | null;
  /** ISO weekdays that are working days; defaults to Monday to Friday. */
  workingDaysOfWeek?: readonly number[] | undefined;
}

/**
 * The working days an employee was expected to work in a period: the
 * working week minus location holidays, on days they were employed. The
 * same days that leave requests count (LEA-001), so absence days are a
 * subset of them.
 *
 * @example
 * plannedWorkingDates({
 *   startDate: "2026-03-02",
 *   endDate: "2026-03-08",
 *   employmentPeriods: [{ start: "2026-03-04", end: null }],
 * }); // => ["2026-03-04", "2026-03-05", "2026-03-06"]
 */
export function plannedWorkingDates(input: PlannedDaysInput): string[] {
  const { breakdown } = calculateWorkingDays({
    startDate: input.startDate,
    endDate: input.endDate,
    holidays: input.holidays ? [...input.holidays] : undefined,
    workingDaysOfWeek: input.workingDaysOfWeek,
  });
  return breakdown.workingDays.filter((date) =>
    isEmployedOn(input.employmentPeriods, date),
  );
}
