import { Temporal } from "temporal-polyfill";
import type { BreakInterval, WorkSession } from "./fold-sessions.js";

/**
 * Allocate closed work sessions to local calendar days. A session without a
 * clock-out (still open, or closed implicitly by a later clock-in) is a
 * recorded punch with no end: it is kept, whole and without invented elapsed
 * time, on the local day of its clock-in only (TIM-003/TIM-004), so it is
 * never dropped and never repeated on later days with a fabricated start.
 * See `daysAfterOpenSession` for the later days an open session leaves
 * unresolved.
 * @example
 * splitSessionsByLocalDay([], "2026-01-01", "2026-01-01", "Europe/Madrid");
 */
export function splitSessionsByLocalDay(
  sessions: readonly WorkSession[],
  startDate: string,
  endDate: string,
  timeZone: string,
): Map<string, WorkSession[]> {
  const result = new Map<string, WorkSession[]>();
  const last = Temporal.PlainDate.from(endDate);
  for (
    let day = Temporal.PlainDate.from(startDate);
    Temporal.PlainDate.compare(day, last) <= 0;
    day = day.add({ days: 1 })
  ) {
    const start = day.toZonedDateTime(timeZone).epochMilliseconds;
    const end = day
      .add({ days: 1 })
      .toZonedDateTime(timeZone).epochMilliseconds;
    const parts: WorkSession[] = [];
    for (const session of sessions) {
      const from = Temporal.Instant.from(session.clockIn).epochMilliseconds;
      if (!session.clockOut) {
        if (from >= start && from < end) parts.push(session);
        continue;
      }
      const to = Temporal.Instant.from(session.clockOut).epochMilliseconds;
      const partStart = Math.max(start, from);
      const partEnd = Math.min(end, to);
      if (partStart >= partEnd) continue;
      const breaks: BreakInterval[] = [];
      for (const interval of session.breaks) {
        if (!interval.breakEnd) continue;
        const bStart = Math.max(
          partStart,
          Temporal.Instant.from(interval.breakStart).epochMilliseconds,
        );
        const bEnd = Math.min(
          partEnd,
          Temporal.Instant.from(interval.breakEnd).epochMilliseconds,
        );
        if (bStart < bEnd)
          breaks.push({
            breakStart:
              Temporal.Instant.fromEpochMilliseconds(bStart).toString(),
            breakEnd: Temporal.Instant.fromEpochMilliseconds(bEnd).toString(),
            durationMinutes: Math.round((bEnd - bStart) / 60000),
          });
      }
      const gross = Math.round((partEnd - partStart) / 60000);
      const breakMinutes = breaks.reduce(
        (sum, value) => sum + value.durationMinutes,
        0,
      );
      parts.push({
        clockIn: Temporal.Instant.fromEpochMilliseconds(partStart).toString(),
        clockOut: Temporal.Instant.fromEpochMilliseconds(partEnd).toString(),
        isOpen: false,
        breaks,
        grossDurationMinutes: gross,
        totalBreakMinutes: breakMinutes,
        netWorkedDurationMinutes: Math.max(0, gross - breakMinutes),
      });
    }
    result.set(day.toString(), parts);
  }
  return result;
}

/**
 * Local days of the period after the clock-in day of a still-open session
 * (missing clock-out). They carry an anomaly marker but no session: the
 * employee may still be at work, or forgot to clock out, and showing the
 * original start time again on each of them would suggest clock-ins that
 * never happened. Sessions closed implicitly by a later clock-in are not
 * carried: the next clock-in shows they ended.
 * @example
 * daysAfterOpenSession(
 *   [{ clockIn: "2026-11-02T07:00:00Z", isOpen: true, breaks: [],
 *      grossDurationMinutes: 0, totalBreakMinutes: 0, netWorkedDurationMinutes: 0 }],
 *   "2026-11-02", "2026-11-04", "Europe/Madrid",
 * ); // => Set { "2026-11-03", "2026-11-04" }
 */
export function daysAfterOpenSession(
  sessions: readonly WorkSession[],
  startDate: string,
  endDate: string,
  timeZone: string,
): Set<string> {
  const days = new Set<string>();
  const first = Temporal.PlainDate.from(startDate);
  const last = Temporal.PlainDate.from(endDate);
  for (const session of sessions) {
    if (!session.isOpen || session.clockOut) continue;
    const clockInDay = Temporal.Instant.from(session.clockIn)
      .toZonedDateTimeISO(timeZone)
      .toPlainDate();
    let day = clockInDay.add({ days: 1 });
    if (Temporal.PlainDate.compare(day, first) < 0) day = first;
    for (
      ;
      Temporal.PlainDate.compare(day, last) <= 0;
      day = day.add({ days: 1 })
    )
      days.add(day.toString());
  }
  return days;
}
