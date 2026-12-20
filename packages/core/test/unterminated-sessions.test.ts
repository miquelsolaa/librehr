import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { foldSessions } from "../src/time/fold-sessions.js";
import type { TimeEvent, TimeEventType } from "../src/time/events.js";
import {
  buildLocalPeriodTimesheet,
  type ScheduleSpan,
} from "../src/time/period-timesheet.js";
import { dateInZone } from "../src/calendar/business-date.js";

// TIM-003/TIM-004: a session that never got its clock-out (still open, or
// superseded by a later clock-in) is a recorded punch. It must stay on its
// clock-in day as an anomaly, never vanish and never be copied onto later
// days with a fabricated start time.

const schedules: ScheduleSpan[] = [
  {
    isDefault: true,
    effectiveFrom: null,
    effectiveTo: null,
    rules: Array.from({ length: 7 }, (_, i) => ({
      dayOfWeek: i + 1,
      expectedHours: 8,
    })),
  },
];

let counter = 0;
function event(
  eventType: TimeEventType,
  occurredAt: string,
  extra: Partial<TimeEvent> = {},
): TimeEvent {
  counter += 1;
  return {
    id: `e${counter}`,
    organizationId: "org",
    employeeId: "emp",
    eventType,
    occurredAt,
    recordedAt: extra.recordedAt ?? occurredAt,
    source: "web",
    actorId: "user",
    prevHash: null,
    hash: `h${counter}`,
    ...extra,
  };
}

function timesheet(
  events: TimeEvent[],
  startDate: string,
  endDate: string,
  timeZone: string,
) {
  const result = buildLocalPeriodTimesheet({
    startDate,
    endDate,
    timeZone,
    sessions: foldSessions(events),
    schedules,
  });
  if (!result.ok) throw new Error("schedule expected");
  return new Map(result.days.map((day) => [day.date, day]));
}

describe("sessions without a clock-out", () => {
  it("keeps a session closed by a later clock-in on its own day as an anomaly", () => {
    // Monday 08:00 in, clock-out forgotten; Tuesday 08:00 in, 17:00 out.
    const days = timesheet(
      [
        event("clock_in", "2026-11-02T07:00:00Z"),
        event("clock_in", "2026-11-03T07:00:00Z"),
        event("clock_out", "2026-11-03T16:00:00Z"),
      ],
      "2026-11-02",
      "2026-11-04",
      "Europe/Madrid",
    );
    const monday = days.get("2026-11-02")!;
    expect(monday.sessions).toHaveLength(1);
    expect(monday.sessions[0]).toMatchObject({
      clockIn: "2026-11-02T07:00:00Z",
      isOpen: false,
    });
    expect(monday.sessions[0]?.clockOut).toBeUndefined();
    expect(monday.totalWorkedMinutes).toBe(0);
    expect(monday.hasAnomaly).toBe(true);

    const tuesday = days.get("2026-11-03")!;
    expect(tuesday.sessions).toHaveLength(1);
    expect(tuesday.totalWorkedMinutes).toBe(540);
    expect(tuesday.hasAnomaly).toBe(false);
    expect(days.get("2026-11-04")!.hasAnomaly).toBe(false);
  });

  it("shows a still-open session only on its clock-in day and flags later days without a start time", () => {
    const days = timesheet(
      [event("clock_in", "2026-11-03T07:00:00Z")],
      "2026-11-02",
      "2026-11-05",
      "Europe/Madrid",
    );
    expect(days.get("2026-11-02")!.hasAnomaly).toBe(false);
    expect(days.get("2026-11-03")!.sessions).toHaveLength(1);
    expect(days.get("2026-11-03")!.hasAnomaly).toBe(true);
    for (const date of ["2026-11-04", "2026-11-05"]) {
      expect(days.get(date)!.sessions).toEqual([]);
      expect(days.get(date)!.hasAnomaly).toBe(true);
      expect(days.get(date)!.totalWorkedMinutes).toBe(0);
    }
  });

  it("places a clock-in just before local midnight on that local day", () => {
    // 23:59 in Madrid (UTC+1 in November) is 22:59Z.
    const days = timesheet(
      [
        event("clock_in", "2026-11-02T22:59:00Z"),
        event("clock_in", "2026-11-03T07:00:00Z"),
        event("clock_out", "2026-11-03T15:00:00Z"),
      ],
      "2026-11-02",
      "2026-11-03",
      "Europe/Madrid",
    );
    expect(days.get("2026-11-02")!.sessions[0]?.clockIn).toBe(
      "2026-11-02T22:59:00Z",
    );
    expect(days.get("2026-11-02")!.hasAnomaly).toBe(true);
    expect(days.get("2026-11-03")!.sessions).toHaveLength(1);
    expect(days.get("2026-11-03")!.hasAnomaly).toBe(false);
  });

  it("uses the local day across the spring-forward change in Madrid", () => {
    // 2026-03-29 01:30 local (UTC+1) is 00:30Z; the day only has 23 hours.
    const days = timesheet(
      [
        event("clock_in", "2026-03-29T00:30:00Z"),
        event("clock_in", "2026-03-29T22:30:00Z"), // 00:30 on the 30th (UTC+2)
        event("clock_out", "2026-03-30T06:30:00Z"),
      ],
      "2026-03-29",
      "2026-03-30",
      "Europe/Madrid",
    );
    expect(days.get("2026-03-29")!.sessions).toHaveLength(1);
    expect(days.get("2026-03-29")!.hasAnomaly).toBe(true);
    expect(days.get("2026-03-30")!.totalWorkedMinutes).toBe(480);
    expect(days.get("2026-03-30")!.hasAnomaly).toBe(false);
  });

  it("uses the Canary local day, not the Madrid one", () => {
    // 23:30 on 2 November in the Canaries (UTC+0) is already 3 November in Madrid.
    const events = [
      event("clock_in", "2026-11-02T23:30:00Z"),
      event("clock_in", "2026-11-03T08:00:00Z"),
      event("clock_out", "2026-11-03T16:00:00Z"),
    ];
    const canary = timesheet(
      events,
      "2026-11-02",
      "2026-11-03",
      "Atlantic/Canary",
    );
    expect(canary.get("2026-11-02")!.hasAnomaly).toBe(true);
    expect(canary.get("2026-11-02")!.sessions).toHaveLength(1);
    expect(canary.get("2026-11-03")!.hasAnomaly).toBe(false);
    const madrid = timesheet(
      events,
      "2026-11-02",
      "2026-11-03",
      "Europe/Madrid",
    );
    expect(madrid.get("2026-11-02")!.sessions).toEqual([]);
    expect(madrid.get("2026-11-03")!.sessions).toHaveLength(2);
    expect(madrid.get("2026-11-03")!.hasAnomaly).toBe(true);
  });

  it("never drops a recorded clock-in, and never shows one on another day (property)", () => {
    const zones = ["Europe/Madrid", "Atlantic/Canary"] as const;
    const types: TimeEventType[] = [
      "clock_in",
      "clock_in",
      "clock_out",
      "break_start",
      "break_end",
    ];
    const base = Date.parse("2026-03-25T00:00:00Z");
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            type: fc.constantFrom(...types),
            // Ten days in minutes, across the March DST change.
            minute: fc.integer({ min: 0, max: 10 * 24 * 60 - 1 }),
          }),
          { maxLength: 25 },
        ),
        fc.constantFrom(...zones),
        (items, zone) => {
          const seen = new Set<number>();
          const events = items
            .filter((item) => !seen.has(item.minute) && seen.add(item.minute))
            .map((item) =>
              event(
                item.type,
                new Date(base + item.minute * 60_000).toISOString(),
              ),
            );
          const days = timesheet(events, "2026-03-25", "2026-04-04", zone);
          for (const punch of events) {
            if (punch.eventType !== "clock_in") continue;
            const date = dateInZone(new Date(punch.occurredAt), zone);
            const day = days.get(date)!;
            const found = day.sessions.some(
              (s) => Date.parse(s.clockIn) === Date.parse(punch.occurredAt),
            );
            // A zero-length session (clock-out at the same minute) has no part.
            const zeroLength = foldSessions(events).some(
              (s) => s.clockIn === punch.occurredAt && s.clockOut === s.clockIn,
            );
            expect(found || zeroLength).toBe(true);
          }
          for (const [date, day] of days) {
            for (const s of day.sessions) {
              if (s.clockOut) continue;
              expect(dateInZone(new Date(s.clockIn), zone)).toBe(date);
              expect(day.hasAnomaly).toBe(true);
            }
          }
        },
      ),
    );
  });
});

describe("corrections that move a punch", () => {
  it("applies an earlier clock-in and a later clock-out that reference the originals", () => {
    const clockIn = event("clock_in", "2026-11-02T07:00:00Z");
    const clockOut = event("clock_out", "2026-11-02T15:00:00Z");
    const days = timesheet(
      [
        clockIn,
        clockOut,
        event("clock_in", "2026-11-02T06:30:00Z", {
          refEventId: clockIn.id,
          recordedAt: "2026-11-03T09:00:00Z",
          source: "manual",
        }),
        event("correction", "2026-11-02T16:00:00Z", {
          refEventId: clockOut.id,
          recordedAt: "2026-11-03T09:01:00Z",
          source: "manual",
        }),
      ],
      "2026-11-02",
      "2026-11-02",
      "Europe/Madrid",
    );
    const day = days.get("2026-11-02")!;
    expect(day.sessions).toHaveLength(1);
    expect(day.sessions[0]).toMatchObject({
      clockIn: "2026-11-02T06:30:00Z",
      clockOut: "2026-11-02T16:00:00Z",
    });
    expect(day.totalWorkedMinutes).toBe(570);
    expect(day.hasAnomaly).toBe(false);
  });
});
