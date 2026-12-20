import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  daysOffByDate,
  expectedHoursAfterDayOff,
} from "../src/time/days-off.js";
import {
  buildLocalPeriodTimesheet,
  type ScheduleSpan,
} from "../src/time/period-timesheet.js";
import { periodOvertime } from "../src/reports/overtime-summary.js";
import { addDays, datesInRange } from "../src/calendar/business-date.js";

// TIM-004/TIM-006: a public holiday of the employee's location calendar and
// approved leave are not owed time. The timesheet, the month-close snapshot
// and the official export all read expected hours from the same timesheet,
// so it must take them out: 0 on a holiday or a full day of leave, half on
// a half day.

const office: ScheduleSpan = {
  isDefault: true,
  effectiveFrom: null,
  effectiveTo: null,
  // Monday to Friday, 8 h.
  rules: Array.from({ length: 7 }, (_, i) => ({
    dayOfWeek: i + 1,
    expectedHours: i < 5 ? 8 : 0,
  })),
};

const timesheet = (
  startDate: string,
  endDate: string,
  daysOff?: ReadonlyMap<string, number>,
) => {
  const result = buildLocalPeriodTimesheet({
    startDate,
    endDate,
    timeZone: "Europe/Madrid",
    sessions: [],
    schedules: [office],
    daysOff,
  });
  if (!result.ok) throw new Error("unconfigured");
  return result;
};

describe("daysOffByDate", () => {
  it("marks holidays and leave days, half days at the edges", () => {
    const off = daysOffByDate({
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      holidays: ["2026-12-08", "2026-12-25", "2027-01-01"],
      absences: [
        {
          startDate: "2026-12-21",
          endDate: "2026-12-24",
          halfDayStart: true,
          halfDayEnd: true,
        },
      ],
    });
    expect(Object.fromEntries(off)).toEqual({
      "2026-12-08": 1,
      "2026-12-25": 1,
      "2026-12-21": 0.5,
      "2026-12-22": 1,
      "2026-12-23": 1,
      "2026-12-24": 0.5,
    });
  });

  it("halves a one-day request only through halfDayStart", () => {
    const one = (halfDayStart: boolean, halfDayEnd: boolean) =>
      daysOffByDate({
        startDate: "2026-03-01",
        endDate: "2026-03-31",
        holidays: [],
        absences: [
          {
            startDate: "2026-03-02",
            endDate: "2026-03-02",
            halfDayStart,
            halfDayEnd,
          },
        ],
      }).get("2026-03-02");
    expect(one(true, false)).toBe(0.5);
    expect(one(false, true)).toBe(1);
    expect(one(true, true)).toBe(0.5);
  });

  it("clips leave to the period and caps overlaps at a full day", () => {
    const off = daysOffByDate({
      startDate: "2026-03-01",
      endDate: "2026-03-02",
      holidays: ["2026-03-02"],
      absences: [
        {
          startDate: "2026-02-27",
          endDate: "2026-03-02",
          halfDayStart: false,
          halfDayEnd: true,
        },
      ],
    });
    expect(Object.fromEntries(off)).toEqual({
      "2026-03-01": 1,
      "2026-03-02": 1,
    });
  });
});

describe("expected hours on days off (TIM-004, TIM-006)", () => {
  it("expects nothing on a holiday and on leave, half on a half day", () => {
    // A week of vacation that includes Christmas, the Friday a half day.
    const off = daysOffByDate({
      startDate: "2026-12-21",
      endDate: "2026-12-27",
      holidays: ["2026-12-25"],
      absences: [
        {
          startDate: "2026-12-21",
          endDate: "2026-12-24",
          halfDayStart: false,
          halfDayEnd: true,
        },
      ],
    });
    const { days, summary } = timesheet("2026-12-21", "2026-12-27", off);
    expect(days.map((day) => [day.date, day.expectedHours])).toEqual([
      ["2026-12-21", 0],
      ["2026-12-22", 0],
      ["2026-12-23", 0],
      ["2026-12-24", 4],
      ["2026-12-25", 0],
      ["2026-12-26", 0],
      ["2026-12-27", 0],
    ]);
    expect(summary.totalExpectedHours).toBe(4);
    expect(summary.totalOvertimeMinutes).toBe(-240);
  });

  it("keeps the full schedule without days off", () => {
    expect(timesheet("2026-12-21", "2026-12-27").summary).toMatchObject({
      totalExpectedHours: 40,
      totalOvertimeMinutes: -2400,
    });
  });

  it("scales a day's hours by the share off, clamped", () => {
    expect(expectedHoursAfterDayOff(8, undefined)).toBe(8);
    expect(expectedHoursAfterDayOff(7.5, 0.5)).toBe(3.75);
    expect(expectedHoursAfterDayOff(8, 2)).toBe(0);
    expect(expectedHoursAfterDayOff(8, -1)).toBe(8);
  });

  const leave = fc
    .record({
      start: fc.integer({ min: 0, max: 40 }),
      length: fc.integer({ min: 0, max: 10 }),
      halfDayStart: fc.boolean(),
      halfDayEnd: fc.boolean(),
    })
    .map(({ start, length, halfDayStart, halfDayEnd }) => ({
      startDate: addDays("2026-02-20", start),
      endDate: addDays("2026-02-20", start + length),
      halfDayStart,
      halfDayEnd,
    }));
  const input = fc.record({
    holidays: fc.uniqueArray(fc.integer({ min: 0, max: 30 }), {
      maxLength: 6,
    }),
    absences: fc.array(leave, { maxLength: 4 }),
  });

  it("never expects more than the schedule, nor less than 0 (property)", () => {
    fc.assert(
      fc.property(input, ({ holidays, absences }) => {
        const off = daysOffByDate({
          startDate: "2026-03-01",
          endDate: "2026-03-31",
          holidays: holidays.map((n) => addDays("2026-03-01", n)),
          absences,
        });
        for (const fraction of off.values()) {
          expect([0.5, 1]).toContain(fraction);
        }
        const full = timesheet("2026-03-01", "2026-03-31");
        const reduced = timesheet("2026-03-01", "2026-03-31", off);
        reduced.days.forEach((day, i) => {
          const scheduled = full.days[i]!.expectedHours;
          expect(day.expectedHours).toBeGreaterThanOrEqual(0);
          expect(day.expectedHours).toBeLessThanOrEqual(scheduled);
          const share = off.get(day.date) ?? 0;
          expect(day.expectedHours).toBe(scheduled * (1 - share));
        });
        expect(reduced.summary.totalExpectedHours).toBeLessThanOrEqual(
          full.summary.totalExpectedHours,
        );
      }),
    );
  });

  it("agrees with the reports' balance over the same days off (property)", () => {
    fc.assert(
      fc.property(input, ({ holidays, absences }) => {
        const off = daysOffByDate({
          startDate: "2026-03-01",
          endDate: "2026-03-31",
          holidays: holidays.map((n) => addDays("2026-03-01", n)),
          absences,
        });
        const full = timesheet("2026-03-01", "2026-03-31");
        const reduced = timesheet("2026-03-01", "2026-03-31", off);
        // One definition of expected time: the reduced timesheet balances
        // the same as the full one with the days off taken out.
        expect(periodOvertime(reduced.days).balanceMinutes).toBe(
          periodOvertime(full.days, off).balanceMinutes,
        );
        expect(reduced.summary.totalOvertimeMinutes).toBe(
          periodOvertime(reduced.days).balanceMinutes,
        );
      }),
    );
  });

  it("only marks dates inside the period (property)", () => {
    fc.assert(
      fc.property(input, ({ holidays, absences }) => {
        const period = new Set(datesInRange("2026-03-01", "2026-03-31"));
        const off = daysOffByDate({
          startDate: "2026-03-01",
          endDate: "2026-03-31",
          holidays: holidays.map((n) => addDays("2026-02-15", n * 2)),
          absences,
        });
        for (const date of off.keys()) expect(period.has(date)).toBe(true);
      }),
    );
  });
});
