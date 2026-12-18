import { datesInRange, isBeforeDate } from "../calendar/business-date.js";

/** An approved leave request, as stored (inclusive dates, half-day flags). */
export interface ApprovedLeaveSpan {
  startDate: string;
  endDate: string;
  halfDayStart: boolean;
  halfDayEnd: boolean;
}

/**
 * The share of each calendar day the employee does not owe to the schedule
 * (TIM-004, TIM-006): 1 on a holiday of their location calendar, 1 on a day
 * of approved leave, 0.5 on its half-day edges, summed and capped at 1. Days
 * not in the map owe their full schedule.
 *
 * Every calendar day the leave covers counts, whatever the working week: a
 * day the schedule expects nothing on stays at 0 expected hours anyway, and
 * a shift worker rostered on a Saturday of their leave owes nothing for it.
 * Half days follow the leave balance rules: `halfDayStart` halves the first
 * day, `halfDayEnd` halves the last day of a request longer than one day.
 *
 * @example
 * daysOffByDate({
 *   startDate: "2026-12-21",
 *   endDate: "2026-12-27",
 *   holidays: ["2026-12-25"],
 *   absences: [
 *     { startDate: "2026-12-23", endDate: "2026-12-24", halfDayStart: false, halfDayEnd: true },
 *   ],
 * }); // => Map { "2026-12-25" => 1, "2026-12-23" => 1, "2026-12-24" => 0.5 }
 */
export function daysOffByDate(input: {
  startDate: string;
  endDate: string;
  holidays: Iterable<string>;
  absences: readonly ApprovedLeaveSpan[];
}): Map<string, number> {
  const off = new Map<string, number>();
  const inPeriod = (date: string) =>
    !isBeforeDate(date, input.startDate) && !isBeforeDate(input.endDate, date);
  for (const date of input.holidays) if (inPeriod(date)) off.set(date, 1);
  for (const absence of input.absences) {
    const first = isBeforeDate(absence.startDate, input.startDate)
      ? input.startDate
      : absence.startDate;
    const last = isBeforeDate(input.endDate, absence.endDate)
      ? input.endDate
      : absence.endDate;
    if (isBeforeDate(last, first)) continue;
    for (const date of datesInRange(first, last)) {
      const half =
        (absence.halfDayStart && date === absence.startDate) ||
        (absence.halfDayEnd &&
          date === absence.endDate &&
          absence.endDate !== absence.startDate);
      off.set(date, Math.min(1, (off.get(date) ?? 0) + (half ? 0.5 : 1)));
    }
  }
  return off;
}

/**
 * Expected hours of a day once its share off is taken out; `off` is clamped
 * to [0, 1].
 *
 * @example
 * expectedHoursAfterDayOff(8, 0.5); // => 4
 * expectedHoursAfterDayOff(8, 1); // => 0
 */
export function expectedHoursAfterDayOff(
  expectedHours: number,
  off: number | undefined,
): number {
  const share = Math.min(1, Math.max(0, off ?? 0));
  return expectedHours * (1 - share);
}
