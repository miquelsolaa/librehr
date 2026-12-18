import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { foldSessionsWithUnmatched } from "../src/time/fold-sessions.js";
import type { TimeEvent, TimeEventType } from "../src/time/events.js";
import type { WorkSession } from "../src/time/fold-sessions.js";
import {
  buildLocalPeriodTimesheet,
  type ScheduleSpan,
} from "../src/time/period-timesheet.js";
import { findClockedRestWarnings } from "../src/time/clocked-rest.js";

// TIM-005: the timesheet flags a workday that starts less than the minimum
// daily rest (the schedule's, else the organization policy's, else the
// statutory 12 h) after the previous
// workday ended, measured in real time in the employee's zone. A clock-out
// that closed no session is flagged on its day instead of vanishing.

const span = (minimumDailyRestHours?: number): ScheduleSpan => ({
  isDefault: true,
  effectiveFrom: null,
  effectiveTo: null,
  rules: Array.from({ length: 7 }, (_, i) => ({
    dayOfWeek: i + 1,
    expectedHours: 8,
  })),
  ...(minimumDailyRestHours === undefined ? {} : { minimumDailyRestHours }),
});

const closed = (clockIn: string, clockOut: string): WorkSession => {
  const minutes = (Date.parse(clockOut) - Date.parse(clockIn)) / 60000;
  return {
    clockIn,
    clockOut,
    isOpen: false,
    breaks: [],
    grossDurationMinutes: minutes,
    totalBreakMinutes: 0,
    netWorkedDurationMinutes: minutes,
  };
};

const anomalies = (
  sessions: WorkSession[],
  schedules: ScheduleSpan[] = [span()],
  extra: {
    unmatchedClockOuts?: string[];
    timeZone?: string;
    defaultMinimumDailyRestHours?: number;
  } = {},
) => {
  const result = buildLocalPeriodTimesheet({
    startDate: "2026-11-02",
    endDate: "2026-11-06",
    timeZone: extra.timeZone ?? "Europe/Madrid",
    sessions,
    schedules,
    unmatchedClockOuts: extra.unmatchedClockOuts,
    defaultMinimumDailyRestHours: extra.defaultMinimumDailyRestHours,
  });
  if (!result.ok) throw new Error("unconfigured");
  return Object.fromEntries(
    result.days.map((day) => [day.date, day.anomalies]),
  ) as Record<string, string[]>;
};

describe("rest-period anomalies (TIM-005)", () => {
  it("flags a late shift followed by an early one", () => {
    // 14:00-22:00 then 06:00-14:00 Madrid (UTC+1): 8 h of rest.
    const days = anomalies([
      closed("2026-11-02T13:00:00Z", "2026-11-02T21:00:00Z"),
      closed("2026-11-03T05:00:00Z", "2026-11-03T13:00:00Z"),
    ]);
    expect(days["2026-11-02"]).toEqual([]);
    expect(days["2026-11-03"]).toEqual(["insufficient_rest"]);
  });

  it("flags a night shift followed by a morning shift", () => {
    // 22:00-06:00, then 06:00 the same morning: no rest at all.
    const days = anomalies([
      closed("2026-11-03T21:00:00Z", "2026-11-04T05:00:00Z"),
      closed("2026-11-04T05:00:00Z", "2026-11-04T13:00:00Z"),
    ]);
    expect(days["2026-11-03"]).toEqual([]);
    expect(days["2026-11-04"]).toEqual(["insufficient_rest"]);
  });

  it("does not flag a split shift on one day, nor 12 h of rest", () => {
    const days = anomalies([
      closed("2026-11-02T08:00:00Z", "2026-11-02T12:00:00Z"),
      closed("2026-11-02T13:00:00Z", "2026-11-02T19:00:00Z"),
      // Exactly 12 h after 19:00 UTC.
      closed("2026-11-03T07:00:00Z", "2026-11-03T15:00:00Z"),
    ]);
    expect(Object.values(days).flat()).toEqual([]);
  });

  it("uses the schedule's minimum rest", () => {
    const sessions = [
      closed("2026-11-02T08:00:00Z", "2026-11-02T19:00:00Z"),
      closed("2026-11-03T05:00:00Z", "2026-11-03T13:00:00Z"),
    ];
    // 10 h of rest: short of the statutory 12 h, enough for a 9 h schedule.
    expect(anomalies(sessions)["2026-11-03"]).toEqual(["insufficient_rest"]);
    expect(anomalies(sessions, [span(9)])["2026-11-03"]).toEqual([]);
    expect(anomalies(sessions, [span(14)])["2026-11-03"]).toEqual([
      "insufficient_rest",
    ]);
  });

  it("falls back to the organization policy's rest, after the schedule's", () => {
    const sessions = [
      closed("2026-11-02T08:00:00Z", "2026-11-02T19:00:00Z"),
      closed("2026-11-03T05:00:00Z", "2026-11-03T13:00:00Z"),
    ];
    // 10 h of rest: a 9 h policy accepts it when no schedule sets a rest...
    const policy9 = { defaultMinimumDailyRestHours: 9 };
    expect(anomalies(sessions, [span()], policy9)["2026-11-03"]).toEqual([]);
    expect(
      anomalies(sessions, [span()], { defaultMinimumDailyRestHours: 11 })[
        "2026-11-03"
      ],
    ).toEqual(["insufficient_rest"]);
    // ...but the schedule in force wins over the policy, as in the roster.
    expect(anomalies(sessions, [span(12)], policy9)["2026-11-03"]).toEqual([
      "insufficient_rest",
    ]);
    const explicit: ScheduleSpan = {
      ...span(9),
      isDefault: false,
      effectiveFrom: "2026-11-01",
    };
    expect(
      anomalies(sessions, [span(12), explicit], {
        defaultMinimumDailyRestHours: 14,
      })["2026-11-03"],
    ).toEqual([]);
  });

  it("checks the first day against the day before the period", () => {
    const days = anomalies([
      closed("2026-11-01T14:00:00Z", "2026-11-01T22:00:00Z"),
      closed("2026-11-02T06:00:00Z", "2026-11-02T14:00:00Z"),
    ]);
    expect(days["2026-11-02"]).toEqual(["insufficient_rest"]);
  });

  it("groups workdays by the employee's local date", () => {
    // 23:30 UTC on the 2nd is already the 3rd in Madrid but not in Lisbon.
    const sessions = [
      closed("2026-11-02T08:00:00Z", "2026-11-02T16:00:00Z"),
      closed("2026-11-02T23:30:00Z", "2026-11-03T03:00:00Z"),
    ];
    expect(anomalies(sessions)["2026-11-03"]).toEqual(["insufficient_rest"]);
    expect(
      anomalies(sessions, [span()], { timeZone: "Europe/Lisbon" })[
        "2026-11-02"
      ],
    ).toEqual([]);
  });

  it("measures real time across a DST change", () => {
    // Madrid leaves summer time on 25 October 2026 (25 h day). 20:00 local
    // on the 24th (18:00 UTC) to 07:00 local on the 25th (06:00 UTC) is 12 h
    // of real time although the wall clocks are 11 h apart.
    const result = findClockedRestWarnings(
      [
        closed("2026-10-24T10:00:00Z", "2026-10-24T18:00:00Z"),
        closed("2026-10-25T06:00:00Z", "2026-10-25T14:00:00Z"),
      ],
      {
        timeZone: "Europe/Madrid",
        defaultRestHours: 12,
        restHoursOn: () => undefined,
      },
    );
    expect(result).toEqual([]);
  });

  it("ignores a workday without any clock-out", () => {
    const open: WorkSession = {
      clockIn: "2026-11-02T13:00:00Z",
      isOpen: true,
      breaks: [],
      grossDurationMinutes: 0,
      totalBreakMinutes: 0,
      netWorkedDurationMinutes: 0,
    };
    const days = anomalies([
      open,
      closed("2026-11-03T05:00:00Z", "2026-11-03T13:00:00Z"),
    ]);
    expect(days["2026-11-02"]).toEqual(["missing_clock_out"]);
    expect(days["2026-11-03"]).toEqual(["missing_clock_out"]);
  });

  it("flags exactly the workdays with too little rest (property)", () => {
    // Back-to-back days with an 8 h shift starting at a chosen hour: rest
    // before day i+1 is 24 h - 8 h + (start[i+1] - start[i]) hours.
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 15 }), {
          minLength: 5,
          maxLength: 5,
        }),
        fc.integer({ min: 1, max: 20 }),
        (starts, required) => {
          const dates = [
            "2026-11-02",
            "2026-11-03",
            "2026-11-04",
            "2026-11-05",
            "2026-11-06",
          ];
          const sessions = starts.map((hour, i) => {
            const start = Date.parse(`${dates[i]}T00:00:00Z`) + hour * 3600_000;
            return closed(
              new Date(start).toISOString(),
              new Date(start + 8 * 3600_000).toISOString(),
            );
          });
          const days = anomalies(sessions, [span(required)], {
            timeZone: "UTC",
          });
          dates.forEach((date, i) => {
            const rest = i === 0 ? Infinity : 16 + starts[i]! - starts[i - 1]!;
            expect(days[date]!.includes("insufficient_rest")).toBe(
              rest < required,
            );
          });
        },
      ),
    );
  });
});

let counter = 0;
const event = (eventType: TimeEventType, occurredAt: string): TimeEvent => {
  counter += 1;
  return {
    id: `e${counter}`,
    organizationId: "org",
    employeeId: "emp",
    eventType,
    occurredAt,
    recordedAt: occurredAt,
    seq: counter,
    source: "manual",
    actorId: "user",
    hash: `h${counter}`,
    prevHash: null,
  };
};

describe("unmatched clock-outs", () => {
  it("are returned by the fold and flagged on their local day", () => {
    const folded = foldSessionsWithUnmatched([
      event("clock_in", "2026-11-03T08:00:00Z"),
      event("clock_out", "2026-11-03T16:00:00Z"),
      // Added by an approved correction without a reference.
      event("clock_out", "2026-11-03T23:30:00Z"),
    ]);
    expect(folded.sessions).toHaveLength(1);
    expect(folded.unmatchedClockOuts).toEqual(["2026-11-03T23:30:00Z"]);
    const days = anomalies(folded.sessions, [span()], {
      unmatchedClockOuts: folded.unmatchedClockOuts,
    });
    // 23:30 UTC is 00:30 on the 4th in Madrid.
    expect(days["2026-11-03"]).toEqual([]);
    expect(days["2026-11-04"]).toEqual(["unmatched_clock_out"]);
  });

  it("are empty when every clock-out closes a session", () => {
    expect(
      foldSessionsWithUnmatched([
        event("clock_in", "2026-11-03T08:00:00Z"),
        event("clock_out", "2026-11-03T16:00:00Z"),
      ]).unmatchedClockOuts,
    ).toEqual([]);
  });
});
