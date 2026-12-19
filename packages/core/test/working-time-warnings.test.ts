import { describe, expect, it } from "vitest";
import {
  findWorkingTimeWarnings,
  rosteredShiftInterval,
  workingTimeContextDates,
  type RosteredShift,
  type WorkingTimeLimits,
} from "../src/index.js";

const MADRID = "Europe/Madrid";
const limits: WorkingTimeLimits = {
  minimumDailyRestHours: 12,
  maximumDailyHours: 9,
  maximumWeeklyHours: 40,
};
const shift = (
  date: string,
  startTime: string,
  endTime: string,
  extra: Partial<RosteredShift> = {},
): RosteredShift => ({ date, startTime, endTime, breakMinutes: 0, ...extra });

const restWarnings = (shifts: RosteredShift[], zone = MADRID) =>
  findWorkingTimeWarnings(shifts, { timeZone: zone, limits }).filter(
    (w) => w.kind === "minimum_rest",
  );

describe("rosteredShiftInterval (TIM-005)", () => {
  it("ends a night shift on the next day", () => {
    const { start, end } = rosteredShiftInterval(
      shift("2026-11-02", "22:00", "06:00"),
      MADRID,
    );
    expect(start.toString()).toBe("2026-11-02T21:00:00Z");
    expect(end.toString()).toBe("2026-11-03T05:00:00Z");
  });

  it("measures real elapsed time across the autumn DST change", () => {
    // 25 October 2026: clocks go back at 03:00 in Madrid, the night lasts 9 h.
    const { start, end } = rosteredShiftInterval(
      shift("2026-10-24", "22:00", "06:00"),
      MADRID,
    );
    expect(end.since(start).total({ unit: "hour" })).toBe(9);
  });

  it("measures real elapsed time across the spring DST change", () => {
    // 29 March 2026: clocks go forward at 02:00 in Madrid, the night lasts 7 h.
    const { start, end } = rosteredShiftInterval(
      shift("2026-03-28", "22:00", "06:00"),
      MADRID,
    );
    expect(end.since(start).total({ unit: "hour" })).toBe(7);
  });
});

describe("findWorkingTimeWarnings: minimum daily rest (ET art. 34.3)", () => {
  it("flags a morning shift that starts as a night shift ends", () => {
    const warnings = restWarnings([
      shift("2026-11-02", "22:00", "06:00"),
      shift("2026-11-03", "06:00", "14:00"),
    ]);
    expect(warnings).toEqual([
      {
        kind: "minimum_rest",
        date: "2026-11-03",
        previousDate: "2026-11-02",
        restMinutes: 0,
        requiredMinutes: 720,
      },
    ]);
  });

  it("counts only 8 h of rest between a night shift and 14:00 the next day", () => {
    const warnings = restWarnings([
      shift("2026-11-02", "22:00", "06:00"),
      shift("2026-11-03", "14:00", "22:00"),
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ restMinutes: 480 });
  });

  it("flags an afternoon shift followed by an early morning shift", () => {
    const warnings = restWarnings([
      shift("2026-11-01", "14:00", "22:00"),
      shift("2026-11-02", "06:00", "14:00"),
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ restMinutes: 480 });
  });

  it("accepts consecutive night shifts and a day off in between", () => {
    expect(
      restWarnings([
        shift("2026-11-02", "22:00", "06:00"),
        shift("2026-11-03", "22:00", "06:00"),
        shift("2026-11-05", "06:00", "14:00"),
      ]),
    ).toEqual([]);
  });

  it("is order independent", () => {
    expect(
      restWarnings([
        shift("2026-11-03", "06:00", "14:00"),
        shift("2026-11-02", "22:00", "06:00"),
      ]),
    ).toHaveLength(1);
  });

  it("uses the real rest across the autumn DST change", () => {
    // 21:00 to 08:00 local is 11 wall hours but 12 real hours that night.
    expect(
      restWarnings([
        shift("2026-10-24", "13:00", "21:00"),
        shift("2026-10-25", "08:00", "16:00"),
      ]),
    ).toEqual([]);
    // The same wall times a week later give 11 real hours.
    expect(
      restWarnings([
        shift("2026-10-31", "13:00", "21:00"),
        shift("2026-11-01", "08:00", "16:00"),
      ]),
    ).toHaveLength(1);
  });

  it("follows the employee's zone, not UTC", () => {
    const pair = [
      shift("2026-10-24", "13:00", "21:00"),
      shift("2026-10-25", "08:00", "16:00"),
    ];
    // In a zone without DST this is 11 h: a warning.
    expect(restWarnings(pair, "UTC")).toHaveLength(1);
  });

  it("applies the rest each shift's schedule requires", () => {
    // 18:00 to 05:00 is 11 h: short of the default 12 h, enough for 10 h.
    const first = shift("2026-11-02", "09:00", "18:00", { breakMinutes: 60 });
    expect(
      restWarnings([first, shift("2026-11-03", "05:00", "13:00")]),
    ).toEqual([
      {
        kind: "minimum_rest",
        date: "2026-11-03",
        previousDate: "2026-11-02",
        restMinutes: 660,
        requiredMinutes: 720,
      },
    ]);
    expect(
      restWarnings([
        first,
        shift("2026-11-03", "05:00", "13:00", { minimumRestHours: 10 }),
      ]),
    ).toEqual([]);
  });
});

describe("findWorkingTimeWarnings: maximum hours (ET art. 34)", () => {
  it("flags a day over the daily maximum, net of the break", () => {
    const warnings = findWorkingTimeWarnings(
      [
        shift("2026-11-02", "08:00", "18:00", { breakMinutes: 30 }),
        shift("2026-11-03", "08:00", "17:30", { breakMinutes: 30 }),
      ],
      { timeZone: MADRID, limits },
    );
    expect(warnings).toEqual([
      {
        kind: "maximum_daily_hours",
        date: "2026-11-02",
        workedMinutes: 570,
        limitMinutes: 540,
      },
    ]);
  });

  it("flags an ISO week over the weekly maximum", () => {
    // Monday 2 to Saturday 7 November 2026: six 7 h shifts, 42 h.
    const week = ["02", "03", "04", "05", "06", "07"].map((d) =>
      shift(`2026-11-${d}`, "08:00", "15:00"),
    );
    const warnings = findWorkingTimeWarnings(week, {
      timeZone: MADRID,
      limits,
    });
    expect(warnings).toEqual([
      {
        kind: "maximum_weekly_hours",
        date: "2026-11-02",
        workedMinutes: 2520,
        limitMinutes: 2400,
      },
    ]);
  });

  it("splits weeks on Monday, across a year boundary", () => {
    // Thu 31 Dec 2026 to Sun 3 Jan 2027 is one ISO week; Mon 4 Jan starts the next.
    const shifts = ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"].map(
      (d) => shift(d, "08:00", "17:00"),
    );
    shifts.push(shift("2027-01-04", "08:00", "17:00"));
    const warnings = findWorkingTimeWarnings(shifts, {
      timeZone: MADRID,
      limits,
    });
    expect(warnings.filter((w) => w.kind === "maximum_weekly_hours")).toEqual(
      [],
    );
  });

  it("returns nothing for an empty roster", () => {
    expect(findWorkingTimeWarnings([], { timeZone: MADRID, limits })).toEqual(
      [],
    );
  });
});

describe("workingTimeContextDates", () => {
  it("covers the ISO week and the day either side", () => {
    expect(workingTimeContextDates("2027-01-01")).toEqual([
      "2026-12-27",
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
      "2027-01-04",
    ]);
  });
});
