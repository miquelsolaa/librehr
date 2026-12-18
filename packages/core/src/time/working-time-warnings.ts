import { Temporal } from "temporal-polyfill";

/**
 * Statutory working-time limits under the Estatuto de los Trabajadores:
 * 12 h minimum rest between workdays (art. 34.3), 9 ordinary hours a day
 * (art. 34.3) and 40 hours a week (art. 34.1). They are the defaults of an
 * organization's working-time policy, which an administrator may change.
 */
export const STATUTORY_WORKING_TIME_LIMITS: WorkingTimeLimits = {
  minimumDailyRestHours: 12,
  maximumDailyHours: 9,
  maximumWeeklyHours: 40,
};

export interface WorkingTimeLimits {
  minimumDailyRestHours: number;
  maximumDailyHours: number;
  maximumWeeklyHours: number;
}

/**
 * How the weekly maximum is measured: per ISO week (Monday to Sunday), or
 * as an average over the calendar year, as ET art. 34.1 allows.
 */
export type WeeklyHoursAveraging = "iso_week" | "annual";

/**
 * TIM-005: an organization's working-time policy. The single shape every
 * check (roster warnings, timesheet) takes, so none of them reads a constant.
 */
export interface WorkingTimePolicy extends WorkingTimeLimits {
  weeklyHoursAveraging: WeeklyHoursAveraging;
}

/**
 * The policy of an organization that configured none. Per ISO week rather
 * than the statutory annual average, so a long week is flagged early.
 */
export const STATUTORY_WORKING_TIME_POLICY: WorkingTimePolicy = {
  ...STATUTORY_WORKING_TIME_LIMITS,
  weeklyHoursAveraging: "iso_week",
};

/** One rostered shift: wall-clock times in the employee's business zone. */
export interface RosteredShift {
  /** Business date the shift starts on, YYYY-MM-DD. */
  date: string;
  /** "HH:mm" on `date`. */
  startTime: string;
  /** "HH:mm"; at or before `startTime` means it ends the next day. */
  endTime: string;
  /** Unpaid break, subtracted from the worked time. */
  breakMinutes: number;
  /**
   * Rest required before this shift, from the schedule in force on its
   * date. Falls back to `limits.minimumDailyRestHours`.
   */
  minimumRestHours?: number | undefined;
}

export type WorkingTimeWarning =
  | {
      kind: "minimum_rest";
      /** Date of the shift that starts too early. */
      date: string;
      /** Date of the shift before it. */
      previousDate: string;
      /** Real minutes between the two, 0 when they overlap. */
      restMinutes: number;
      requiredMinutes: number;
    }
  | {
      kind: "maximum_daily_hours";
      date: string;
      workedMinutes: number;
      limitMinutes: number;
    }
  | {
      kind: "maximum_weekly_hours";
      /** Monday of the ISO week. */
      date: string;
      workedMinutes: number;
      limitMinutes: number;
    }
  | {
      kind: "maximum_annual_hours";
      /** 1 January of the calendar year. */
      date: string;
      workedMinutes: number;
      limitMinutes: number;
    };

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseTime(time: string): Temporal.PlainTime {
  const match = HH_MM.exec(time);
  if (!match) throw new RangeError(`Invalid shift time: ${time}`);
  return new Temporal.PlainTime(Number(match[1]), Number(match[2]));
}

/**
 * The real instants a rostered shift starts and ends at in `timeZone`. An end
 * time at or before the start time ends the next day (so "08:00"-"08:00" is a
 * 24 h shift, as in `calculateNightHours`). Wall times inside a DST gap move
 * forward, so durations are always real elapsed time.
 *
 * @example
 * rosteredShiftInterval(
 *   { date: "2026-11-02", startTime: "22:00", endTime: "06:00", breakMinutes: 0 },
 *   "Europe/Madrid",
 * ); // => { start: 2026-11-02T21:00:00Z, end: 2026-11-03T05:00:00Z }
 */
export function rosteredShiftInterval(
  shift: RosteredShift,
  timeZone: string,
): { start: Temporal.Instant; end: Temporal.Instant } {
  const date = Temporal.PlainDate.from(shift.date);
  const startTime = parseTime(shift.startTime);
  const endTime = parseTime(shift.endTime);
  const endDate =
    Temporal.PlainTime.compare(endTime, startTime) <= 0
      ? date.add({ days: 1 })
      : date;
  return {
    start: date.toZonedDateTime({ timeZone, plainTime: startTime }).toInstant(),
    end: endDate.toZonedDateTime({ timeZone, plainTime: endTime }).toInstant(),
  };
}

function minutesBetween(from: Temporal.Instant, to: Temporal.Instant): number {
  return Math.round((to.epochMilliseconds - from.epochMilliseconds) / 60_000);
}

export type MinimumRestWarning = Extract<
  WorkingTimeWarning,
  { kind: "minimum_rest" }
>;

/**
 * One stretch of work in real time: a rostered shift resolved with
 * {@link rosteredShiftInterval}, or a clocked workday (TIM-004).
 */
export interface WorkedInterval {
  /** Business date the work starts on, YYYY-MM-DD. */
  date: string;
  start: Temporal.Instant;
  end: Temporal.Instant;
  /** Rest required before this interval; falls back to the default. */
  minimumRestHours?: number | undefined;
}

/** The TIM-005 rest rule between two consecutive intervals, else null. */
function restWarning(
  previous: WorkedInterval,
  current: WorkedInterval,
  defaultRestHours: number,
): MinimumRestWarning | null {
  const required = Math.round(
    (current.minimumRestHours ?? defaultRestHours) * 60,
  );
  const rest = Math.max(0, minutesBetween(previous.end, current.start));
  if (rest >= required) return null;
  return {
    kind: "minimum_rest",
    date: current.date,
    previousDate: previous.date,
    restMinutes: rest,
    requiredMinutes: required,
  };
}

/**
 * TIM-005 minimum rest (ET art. 34.3) over worked intervals in real time:
 * a warning for each interval that starts less than its required rest after
 * the end of the one before it (by start). The same rule as the roster
 * warnings of {@link findWorkingTimeWarnings}, for clocked work.
 *
 * @example
 * findMinimumRestWarnings(
 *   [
 *     { date: "2026-11-02", start: Temporal.Instant.from("2026-11-02T13:00:00Z"), end: Temporal.Instant.from("2026-11-02T21:00:00Z") },
 *     { date: "2026-11-03", start: Temporal.Instant.from("2026-11-03T05:00:00Z"), end: Temporal.Instant.from("2026-11-03T13:00:00Z") },
 *   ],
 *   12,
 * ); // => [{ kind: "minimum_rest", date: "2026-11-03", previousDate: "2026-11-02", restMinutes: 480, requiredMinutes: 720 }]
 */
export function findMinimumRestWarnings(
  intervals: readonly WorkedInterval[],
  defaultRestHours: number,
): MinimumRestWarning[] {
  const sorted = [...intervals].sort((a, b) =>
    Temporal.Instant.compare(a.start, b.start),
  );
  const warnings: MinimumRestWarning[] = [];
  sorted.forEach((current, index) => {
    const previous = sorted[index - 1];
    const warning = previous
      ? restWarning(previous, current, defaultRestHours)
      : null;
    if (warning) warnings.push(warning);
  });
  return warnings;
}

function isoWeekMonday(date: string): string {
  const day = Temporal.PlainDate.from(date);
  return day.subtract({ days: day.dayOfWeek - 1 }).toString();
}

function yearStart(date: string): string {
  return `${date.slice(0, 4)}-01-01`;
}

/**
 * The weekly maximum scaled to a calendar year (`weeklyHours` x days in the
 * year / 7), in minutes. An upper bound: it deducts no holidays or vacation,
 * which a collective agreement's annual figure usually does.
 *
 * @example
 * annualWorkingTimeLimitMinutes(40, 2027); // => 125143 (2085.7 h)
 */
export function annualWorkingTimeLimitMinutes(
  weeklyHours: number,
  year: number,
): number {
  const days = Temporal.PlainDate.from({ year, month: 1, day: 1 }).daysInYear;
  return Math.round((weeklyHours * 60 * days) / 7);
}

/**
 * The dates whose shifts decide the warnings of a roster change on `date`:
 * the period the weekly maximum is measured over (its ISO week, or its
 * calendar year with annual averaging) plus the day either side of it (rest
 * across the boundary). Shifts further away start at least a day apart,
 * more than any rest a schedule may require (24 h at most).
 *
 * @example
 * workingTimeContextDates("2026-11-04"); // => "2026-11-01" ... "2026-11-09"
 * workingTimeContextDates("2026-11-04", "annual"); // => "2025-12-31" ... "2027-01-01"
 */
export function workingTimeContextDates(
  date: string,
  averaging: WeeklyHoursAveraging = "iso_week",
): string[] {
  const first = Temporal.PlainDate.from(
    averaging === "annual" ? yearStart(date) : isoWeekMonday(date),
  );
  const days = averaging === "annual" ? first.daysInYear : 7;
  return Array.from({ length: days + 2 }, (_, i) =>
    first.add({ days: i - 1 }).toString(),
  );
}

/**
 * TIM-005: warnings for one employee's roster. Never blocking: a roster may
 * break a limit (a collective agreement can allow it), but the person
 * rostering must be told.
 *
 * - `minimum_rest`: real time between the end of a shift and the start of
 *   the next is under the rest required before the next one.
 * - `maximum_daily_hours`: a shift's worked time (net of its break) is over
 *   the daily maximum. A night shift counts on the date it starts.
 * - `maximum_weekly_hours`: worked time of the shifts starting in one ISO
 *   week (Monday to Sunday) is over the weekly maximum.
 * - `maximum_annual_hours`, instead of the weekly one when the policy
 *   averages over the year: worked time of the shifts starting in one
 *   calendar year is over {@link annualWorkingTimeLimitMinutes}. Pass the
 *   whole year's shifts for this to mean anything.
 *
 * Times are resolved in `timeZone` (the employee's location zone, else the
 * organization's), so night shifts and DST changes count real hours.
 *
 * @example
 * findWorkingTimeWarnings(
 *   [
 *     { date: "2026-11-02", startTime: "22:00", endTime: "06:00", breakMinutes: 0 },
 *     { date: "2026-11-03", startTime: "14:00", endTime: "22:00", breakMinutes: 0 },
 *   ],
 *   { timeZone: "Europe/Madrid", limits: STATUTORY_WORKING_TIME_POLICY },
 * ); // => [{ kind: "minimum_rest", date: "2026-11-03", restMinutes: 480, ... }]
 */
export function findWorkingTimeWarnings(
  shifts: readonly RosteredShift[],
  options: {
    timeZone: string;
    /** A {@link WorkingTimePolicy}; averaging defaults to per ISO week. */
    limits: WorkingTimeLimits & Partial<WorkingTimePolicy>;
  },
): WorkingTimeWarning[] {
  const { timeZone, limits } = options;
  const annual = limits.weeklyHoursAveraging === "annual";
  const resolved = shifts
    .map((shift) => ({ shift, ...rosteredShiftInterval(shift, timeZone) }))
    .sort((a, b) => Temporal.Instant.compare(a.start, b.start));

  const warnings: WorkingTimeWarning[] = [];
  // Worked minutes per ISO week (Monday) or, when annual, per 1 January.
  const periods = new Map<string, number>();
  const dailyLimit = Math.round(limits.maximumDailyHours * 60);

  resolved.forEach((current, index) => {
    const previous = resolved[index - 1];
    const rest = previous
      ? restWarning(
          { date: previous.shift.date, ...previous },
          {
            date: current.shift.date,
            ...current,
            minimumRestHours: current.shift.minimumRestHours,
          },
          limits.minimumDailyRestHours,
        )
      : null;
    if (rest) warnings.push(rest);
    const worked = Math.max(
      0,
      minutesBetween(current.start, current.end) - current.shift.breakMinutes,
    );
    if (worked > dailyLimit) {
      warnings.push({
        kind: "maximum_daily_hours",
        date: current.shift.date,
        workedMinutes: worked,
        limitMinutes: dailyLimit,
      });
    }
    const period = annual
      ? yearStart(current.shift.date)
      : isoWeekMonday(current.shift.date);
    periods.set(period, (periods.get(period) ?? 0) + worked);
  });

  for (const [date, worked] of [...periods].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const limitMinutes = annual
      ? annualWorkingTimeLimitMinutes(
          limits.maximumWeeklyHours,
          Number(date.slice(0, 4)),
        )
      : Math.round(limits.maximumWeeklyHours * 60);
    if (worked > limitMinutes) {
      warnings.push({
        kind: annual ? "maximum_annual_hours" : "maximum_weekly_hours",
        date,
        workedMinutes: worked,
        limitMinutes,
      });
    }
  }
  return warnings;
}
