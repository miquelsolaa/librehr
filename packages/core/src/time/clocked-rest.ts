import { Temporal } from "temporal-polyfill";
import { dateInZone } from "../calendar/business-date.js";
import type { WorkSession } from "./fold-sessions.js";
import {
  findMinimumRestWarnings,
  type MinimumRestWarning,
  type WorkedInterval,
} from "./working-time-warnings.js";

/**
 * TIM-005 rest between clocked workdays. Sessions are grouped into workdays
 * by the local date (in `timeZone`) their clock-in falls on, so a split
 * shift (out for lunch, back in the afternoon) is one workday and a night
 * shift belongs to the day it starts. A workday runs from its first clock-in
 * to its last clock-out; a session without a clock-out does not extend it
 * (that day is already flagged as missing one), and a workday with no
 * clock-out at all is left out, as its end is unknown.
 *
 * Rest required before a workday comes from `restHoursOn(date)` (the
 * schedule in force), else `defaultRestHours`.
 *
 * @example
 * findClockedRestWarnings(
 *   [closed("2026-11-02T13:00:00Z", "2026-11-02T21:00:00Z"),
 *    closed("2026-11-03T05:00:00Z", "2026-11-03T13:00:00Z")],
 *   { timeZone: "Europe/Madrid", defaultRestHours: 12, restHoursOn: () => undefined },
 * ); // => [{ kind: "minimum_rest", date: "2026-11-03", restMinutes: 480, ... }]
 */
export function findClockedRestWarnings(
  sessions: readonly WorkSession[],
  options: {
    timeZone: string;
    defaultRestHours: number;
    restHoursOn: (date: string) => number | undefined;
  },
): MinimumRestWarning[] {
  const workdays = new Map<
    string,
    { start: Temporal.Instant; end: Temporal.Instant | null }
  >();
  for (const session of sessions) {
    const start = Temporal.Instant.from(session.clockIn);
    const end = session.clockOut
      ? Temporal.Instant.from(session.clockOut)
      : null;
    const date = dateInZone(new Date(session.clockIn), options.timeZone);
    const day = workdays.get(date);
    if (!day) {
      workdays.set(date, { start, end });
      continue;
    }
    if (Temporal.Instant.compare(start, day.start) < 0) day.start = start;
    if (end && (!day.end || Temporal.Instant.compare(end, day.end) > 0))
      day.end = end;
  }
  const intervals: WorkedInterval[] = [];
  for (const [date, day] of workdays) {
    if (!day.end) continue;
    intervals.push({
      date,
      start: day.start,
      end: day.end,
      minimumRestHours: options.restHoursOn(date),
    });
  }
  return findMinimumRestWarnings(intervals, options.defaultRestHours);
}
