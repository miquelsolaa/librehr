import {
  dateInZone,
  datesInRange,
  isBeforeDate,
  isoDayOfWeek,
} from "../calendar/business-date.js";
import { findClockedRestWarnings } from "./clocked-rest.js";
import { expectedHoursAfterDayOff } from "./days-off.js";
import { isEmployedOn, type EmploymentPeriod } from "./employment-periods.js";
import type { WorkSession } from "./fold-sessions.js";
import {
  daysAfterOpenSession,
  splitSessionsByLocalDay,
} from "./local-day-sessions.js";
import type { ScheduleRule } from "./schedules.js";
import {
  calculateDailyTimesheet,
  calculatePeriodTimesheet,
  type DayTimesheetSummary,
  type PeriodTimesheetSummary,
  type TimesheetAnomaly,
} from "./timesheet-calculator.js";
import { STATUTORY_WORKING_TIME_LIMITS } from "./working-time-warnings.js";

/**
 * A schedule that applies to an employee over a span of calendar days. The
 * organization default schedule (`isDefault`) has no bounds and applies to
 * any day not covered by an explicit assignment.
 */
export interface ScheduleSpan {
  isDefault: boolean;
  /** First day (inclusive); null for the organization default. */
  effectiveFrom: string | null;
  /** Last day (inclusive); null when open-ended. */
  effectiveTo: string | null;
  rules: readonly Pick<ScheduleRule, "dayOfWeek" | "expectedHours">[];
  /**
   * TIM-005 rest before a workday; omitted: the input's
   * `defaultMinimumDailyRestHours`.
   */
  minimumDailyRestHours?: number | undefined;
}

/**
 * The schedule in force on a calendar date: the explicit assignment with the
 * latest start covering the date, else the organization default, else null.
 *
 * @example
 * resolveScheduleForDate(
 *   [{ isDefault: false, effectiveFrom: "2026-01-01", effectiveTo: null, rules: [] }],
 *   "2026-03-29",
 * ); // => the 2026-01-01 span
 */
export function resolveScheduleForDate(
  spans: readonly ScheduleSpan[],
  date: string,
): ScheduleSpan | null {
  let best: ScheduleSpan | null = null;
  for (const span of spans) {
    if (span.isDefault || span.effectiveFrom === null) continue;
    if (isBeforeDate(date, span.effectiveFrom)) continue;
    if (span.effectiveTo !== null && isBeforeDate(span.effectiveTo, date))
      continue;
    if (
      best?.effectiveFrom == null ||
      isBeforeDate(best.effectiveFrom, span.effectiveFrom)
    ) {
      best = span;
    }
  }
  return best ?? spans.find((span) => span.isDefault) ?? null;
}

export type LocalPeriodTimesheetResult =
  | { ok: true; days: DayTimesheetSummary[]; summary: PeriodTimesheetSummary }
  | { ok: false; reason: "SCHEDULE_NOT_CONFIGURED"; date: string };

export interface LocalPeriodTimesheetInput {
  startDate: string;
  endDate: string;
  /** IANA zone whose midnights bound each day (location, else organization). */
  timeZone: string;
  sessions: readonly WorkSession[];
  /** Every schedule span that may cover the period, fetched once. */
  schedules: readonly ScheduleSpan[];
  /**
   * When the employee was employed (TIM-006). A day outside every period
   * expects 0 hours and needs no schedule. Omitted or null: employed every
   * day (unknown, legacy data).
   */
  employmentPeriods?: readonly EmploymentPeriod[] | null | undefined;
  /**
   * Share of each day not owed to the schedule (location holidays, approved
   * leave; see `daysOffByDate`), which reduces its expected hours.
   */
  daysOff?: ReadonlyMap<string, number> | undefined;
  /** Clock-outs that closed no session (`foldSessionsWithUnmatched`). */
  unmatchedClockOuts?: readonly string[] | undefined;
  /**
   * TIM-005 rest required before a workday no schedule covers: the
   * organization's working-time policy. Omitted: the statutory 12 h.
   */
  defaultMinimumDailyRestHours?: number | undefined;
}

/**
 * Builds a timesheet for a period of local calendar days (TIM-004/TIM-005).
 * Each day runs from local midnight to the next local midnight, so a daylight
 * saving day is 23 or 25 hours long and work is counted by real elapsed time.
 * Expected hours come from the schedule in force on each day, less the
 * share of the day in `daysOff` (0 on a holiday or a full day of leave, half
 * on a half day); a day with no schedule at all makes the whole period
 * unconfigured. Days outside the `employmentPeriods` expect 0 hours and are
 * never unconfigured, so a period with no employed day always succeeds; work
 * recorded on them still counts.
 *
 * Anomalies: a missing clock-out, a clock-out that closed no session, and a
 * workday that starts less than the minimum daily rest after the previous
 * one (TIM-005), measured in real time in `timeZone`. The rest required is
 * the one of the schedule in force on the day (explicit assignment, else the
 * organization default), else `defaultMinimumDailyRestHours`: the same
 * precedence as the roster warnings.
 *
 * @example
 * buildLocalPeriodTimesheet({
 *   startDate: "2026-03-29",
 *   endDate: "2026-03-29",
 *   timeZone: "Europe/Madrid",
 *   sessions: [],
 *   schedules: [{ isDefault: true, effectiveFrom: null, effectiveTo: null, rules: [] }],
 * }); // => { ok: true, days: [{ date: "2026-03-29", expectedHours: 0, ... }], ... }
 */
export function buildLocalPeriodTimesheet(
  input: LocalPeriodTimesheetInput,
): LocalPeriodTimesheetResult {
  const sessionsByDay = splitSessionsByLocalDay(
    input.sessions,
    input.startDate,
    input.endDate,
    input.timeZone,
  );
  const carried = daysAfterOpenSession(
    input.sessions,
    input.startDate,
    input.endDate,
    input.timeZone,
  );
  const flagged = periodAnomalies(input);
  const days: DayTimesheetSummary[] = [];
  const periods = input.employmentPeriods ?? null;
  for (const date of datesInRange(input.startDate, input.endDate)) {
    const dayOfWeek = isoDayOfWeek(date);
    const sessions = sessionsByDay.get(date) ?? [];
    const anomaly = {
      openSessionCarriedOver: carried.has(date),
      otherAnomalies: flagged.get(date) ?? [],
    };
    if (!isEmployedOn(periods, date)) {
      days.push(
        calculateDailyTimesheet(
          date,
          sessions,
          {
            dayOfWeek,
            expectedHours: 0,
          },
          anomaly,
        ),
      );
      continue;
    }
    const schedule = resolveScheduleForDate(input.schedules, date);
    if (!schedule) {
      return { ok: false, reason: "SCHEDULE_NOT_CONFIGURED", date };
    }
    const rule = schedule.rules.find((item) => item.dayOfWeek === dayOfWeek);
    days.push(
      calculateDailyTimesheet(
        date,
        sessions,
        {
          dayOfWeek,
          expectedHours: expectedHoursAfterDayOff(
            rule?.expectedHours ?? 0,
            input.daysOff?.get(date),
          ),
        },
        anomaly,
      ),
    );
  }
  return { ok: true, days, summary: calculatePeriodTimesheet(days) };
}

/**
 * Anomalies only the whole period can tell, by local date: rest shorter than
 * required before a workday, and clock-outs that closed no session. Sessions
 * of the day before the period count as the previous workday of its first.
 */
function periodAnomalies(
  input: LocalPeriodTimesheetInput,
): Map<string, TimesheetAnomaly[]> {
  const flagged = new Map<string, TimesheetAnomaly[]>();
  const flag = (date: string, kind: TimesheetAnomaly) => {
    const kinds = flagged.get(date) ?? [];
    if (!kinds.includes(kind)) kinds.push(kind);
    flagged.set(date, kinds);
  };
  const rest = findClockedRestWarnings(input.sessions, {
    timeZone: input.timeZone,
    defaultRestHours:
      input.defaultMinimumDailyRestHours ??
      STATUTORY_WORKING_TIME_LIMITS.minimumDailyRestHours,
    restHoursOn: (date) =>
      resolveScheduleForDate(input.schedules, date)?.minimumDailyRestHours,
  });
  for (const warning of rest) flag(warning.date, "insufficient_rest");
  for (const at of input.unmatchedClockOuts ?? [])
    flag(dateInZone(new Date(at), input.timeZone), "unmatched_clock_out");
  return flagged;
}
