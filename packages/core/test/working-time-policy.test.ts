import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { Temporal } from "temporal-polyfill";
import {
  annualWorkingTimeLimitMinutes,
  findWorkingTimeWarnings,
  STATUTORY_WORKING_TIME_POLICY,
  workingTimeContextDates,
  type RosteredShift,
  type WorkingTimePolicy,
} from "../src/index.js";

const MADRID = "Europe/Madrid";
const annual: WorkingTimePolicy = {
  ...STATUTORY_WORKING_TIME_POLICY,
  weeklyHoursAveraging: "annual",
};

/** One shift a day from `from` for `days` days, `hours` long from 08:00. */
function daily(from: string, days: number, endTime: string): RosteredShift[] {
  const start = Temporal.PlainDate.from(from);
  return Array.from({ length: days }, (_, i) => ({
    date: start.add({ days: i }).toString(),
    startTime: "08:00",
    endTime,
    breakMinutes: 0,
  }));
}

describe("organization working-time policy (TIM-005)", () => {
  it("defaults to the Spanish statutory values", () => {
    expect(STATUTORY_WORKING_TIME_POLICY).toEqual({
      minimumDailyRestHours: 12,
      maximumDailyHours: 9,
      maximumWeeklyHours: 40,
      weeklyHoursAveraging: "iso_week",
    });
  });

  it("uses the organization's figures instead of the statutory ones", () => {
    const warnings = findWorkingTimeWarnings(daily("2027-03-01", 2, "16:00"), {
      timeZone: MADRID,
      limits: {
        ...STATUTORY_WORKING_TIME_POLICY,
        maximumDailyHours: 7.5,
        maximumWeeklyHours: 15,
      },
    });
    expect(
      warnings.map((w) => [
        w.kind,
        w.date,
        "limitMinutes" in w ? w.limitMinutes : null,
      ]),
    ).toEqual([
      ["maximum_daily_hours", "2027-03-01", 450],
      ["maximum_daily_hours", "2027-03-02", 450],
      ["maximum_weekly_hours", "2027-03-01", 900],
    ]);
  });
});

describe("annual averaging of the weekly maximum (ET art. 34.1)", () => {
  it("scales the weekly maximum to the calendar year, leap years included", () => {
    // 40 h x 365 / 7 and 40 h x 366 / 7, in minutes.
    expect(annualWorkingTimeLimitMinutes(40, 2027)).toBe(125143);
    expect(annualWorkingTimeLimitMinutes(40, 2028)).toBe(125486);
  });

  it("allows a long week when the year stays under the average", () => {
    // Six 8 h days, 48 h in one ISO week.
    const week = daily("2027-03-01", 6, "16:00");
    expect(
      findWorkingTimeWarnings(week, { timeZone: MADRID, limits: annual }),
    ).toEqual([]);
    expect(
      findWorkingTimeWarnings(week, {
        timeZone: MADRID,
        limits: STATUTORY_WORKING_TIME_POLICY,
      }).map((w) => w.kind),
    ).toEqual(["maximum_weekly_hours"]);
  });

  it("warns once for a year over the average, dated 1 January", () => {
    // 7 h every day of 2027: 2555 h against 2085.7 h.
    const warnings = findWorkingTimeWarnings(
      daily("2027-01-01", 365, "15:00"),
      {
        timeZone: MADRID,
        limits: annual,
      },
    );
    expect(warnings).toEqual([
      {
        kind: "maximum_annual_hours",
        date: "2027-01-01",
        workedMinutes: 153300,
        limitMinutes: 125143,
      },
    ]);
  });

  it("counts a night shift in the year it starts", () => {
    const shifts: RosteredShift[] = [
      {
        date: "2027-12-31",
        startTime: "22:00",
        endTime: "06:00",
        breakMinutes: 0,
      },
    ];
    const tiny = { ...annual, maximumWeeklyHours: 0.05 };
    // 0.05 h x 365 / 7 is 156 min; 0.05 h x 366 / 7 is 157 min.
    expect(
      findWorkingTimeWarnings(shifts, { timeZone: MADRID, limits: tiny }),
    ).toEqual([
      expect.objectContaining({
        kind: "maximum_annual_hours",
        date: "2027-01-01",
        limitMinutes: 156,
      }),
    ]);
  });

  it("never warns weekly in annual mode, whatever the roster", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 60 }),
        fc.constantFrom("10:00", "14:00", "18:00", "20:00"),
        (days, endTime) => {
          const warnings = findWorkingTimeWarnings(
            daily("2027-06-07", days, endTime),
            { timeZone: MADRID, limits: annual },
          );
          return warnings.every((w) => w.kind !== "maximum_weekly_hours");
        },
      ),
    );
  });

  it("widens the context to the whole year and its two neighbours", () => {
    const dates = workingTimeContextDates("2028-06-15", "annual");
    expect(dates).toHaveLength(368);
    expect(dates[0]).toBe("2027-12-31");
    expect(dates.at(-1)).toBe("2029-01-01");
    expect(workingTimeContextDates("2028-06-15", "iso_week")).toEqual(
      workingTimeContextDates("2028-06-15"),
    );
  });
});
