import { isBeforeDate } from "../calendar/business-date.js";
import { calculateWorkingDays } from "../calendar/working-days.js";

/** An approved absence as stored on a leave request (LEA-001). */
export interface AbsenceSpan {
  startDate: string;
  endDate: string;
  halfDayStart: boolean;
  halfDayEnd: boolean;
}

export interface AbsenceDayOptions {
  /** First and last day reported (inclusive). */
  rangeStart: string;
  rangeEnd: string;
  /** Holidays of the employee's location calendar (LEA-003). */
  holidays?: ReadonlySet<string> | readonly string[] | undefined;
  /** ISO weekdays that are working days; defaults to Monday to Friday. */
  workingDaysOfWeek?: readonly number[] | undefined;
}

/**
 * The working days of an absence that fall inside a reporting range, each
 * with the fraction of the day taken (1, or 0.5 on a half day). Days are
 * counted as when the request was made (working week minus location
 * holidays, half days on the first and last day), so splitting a request
 * across consecutive months gives the same total as the whole request.
 *
 * @example
 * absenceDaysByDate(
 *   { startDate: "2026-03-30", endDate: "2026-04-02", halfDayStart: true, halfDayEnd: false },
 *   { rangeStart: "2026-03-01", rangeEnd: "2026-03-31" },
 * ); // => Map { "2026-03-30" => 0.5, "2026-03-31" => 1 }
 */
export function absenceDaysByDate(
  absence: AbsenceSpan,
  options: AbsenceDayOptions,
): Map<string, number> {
  const days = new Map<string, number>();
  const start = isBeforeDate(absence.startDate, options.rangeStart)
    ? options.rangeStart
    : absence.startDate;
  const end = isBeforeDate(options.rangeEnd, absence.endDate)
    ? options.rangeEnd
    : absence.endDate;
  if (isBeforeDate(end, start)) return days;
  const { breakdown } = calculateWorkingDays({
    startDate: start,
    endDate: end,
    holidays: options.holidays ? [...options.holidays] : undefined,
    workingDaysOfWeek: options.workingDaysOfWeek,
  });
  for (const date of breakdown.workingDays) {
    const half =
      (absence.halfDayStart && date === absence.startDate) ||
      (absence.halfDayEnd &&
        date === absence.endDate &&
        absence.endDate !== absence.startDate);
    days.set(date, half ? 0.5 : 1);
  }
  return days;
}

/**
 * Sum of the fractions of {@link absenceDaysByDate}.
 *
 * @example
 * absenceDaysInRange(
 *   { startDate: "2026-03-30", endDate: "2026-04-02", halfDayStart: false, halfDayEnd: true },
 *   { rangeStart: "2026-04-01", rangeEnd: "2026-04-30" },
 * ); // => 1.5
 */
export function absenceDaysInRange(
  absence: AbsenceSpan,
  options: AbsenceDayOptions,
): number {
  let total = 0;
  for (const fraction of absenceDaysByDate(absence, options).values())
    total += fraction;
  return total;
}
