import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  absenceCategory,
  absenceDaysByDate,
  absenceDaysInRange,
  addDays,
  calculateWorkingDays,
  monthPeriod,
  plannedWorkingDates,
  summarizeAbsences,
} from "../src/index.js";

describe("absenceCategory (RPT-001)", () => {
  it("maps standard leave codes to coarse categories", () => {
    expect(absenceCategory({ code: "vacation", isPaid: true })).toBe(
      "vacation",
    );
    expect(absenceCategory({ code: "sick_leave", isPaid: true })).toBe("sick");
    expect(absenceCategory({ code: "birth_childcare", isPaid: true })).toBe(
      "parental",
    );
    expect(
      absenceCategory({ code: "parental_leave_unpaid", isPaid: false }),
    ).toBe("parental");
    expect(absenceCategory({ code: "marriage", isPaid: true })).toBe(
      "paid_leave",
    );
    expect(absenceCategory({ code: "unpaid_leave", isPaid: false })).toBe(
      "unpaid",
    );
  });

  it("puts custom codes in other or unpaid by their paid flag", () => {
    expect(absenceCategory({ code: "volunteering", isPaid: true })).toBe(
      "other",
    );
    expect(absenceCategory({ code: "volunteering", isPaid: false })).toBe(
      "unpaid",
    );
  });
});

describe("absenceDaysByDate (RPT-001, RPT-002)", () => {
  const march = { rangeStart: "2026-03-01", rangeEnd: "2026-03-31" };

  it("clips a request crossing the month end and keeps its half start", () => {
    const days = absenceDaysByDate(
      {
        startDate: "2026-03-30",
        endDate: "2026-04-02",
        halfDayStart: true,
        halfDayEnd: true,
      },
      march,
    );
    expect([...days]).toEqual([
      ["2026-03-30", 0.5],
      ["2026-03-31", 1],
    ]);
  });

  it("applies the half end only in the month holding the last day", () => {
    const span = {
      startDate: "2026-03-30",
      endDate: "2026-04-02",
      halfDayStart: false,
      halfDayEnd: true,
    };
    expect(absenceDaysInRange(span, march)).toBe(2);
    expect(
      absenceDaysInRange(span, {
        rangeStart: "2026-04-01",
        rangeEnd: "2026-04-30",
      }),
    ).toBe(1.5);
  });

  it("skips weekends and location holidays", () => {
    // 2026-04-03 is Good Friday in this test calendar; 04-04/05 a weekend.
    const days = absenceDaysInRange(
      {
        startDate: "2026-04-02",
        endDate: "2026-04-06",
        halfDayStart: false,
        halfDayEnd: false,
      },
      {
        rangeStart: "2026-04-01",
        rangeEnd: "2026-04-30",
        holidays: new Set(["2026-04-03"]),
      },
    );
    expect(days).toBe(2);
  });

  it("counts a single half day once", () => {
    expect(
      absenceDaysInRange(
        {
          startDate: "2026-03-04",
          endDate: "2026-03-04",
          halfDayStart: true,
          halfDayEnd: true,
        },
        march,
      ),
    ).toBe(0.5);
  });

  it("returns nothing outside the range", () => {
    expect(
      absenceDaysByDate(
        {
          startDate: "2026-02-02",
          endDate: "2026-02-06",
          halfDayStart: false,
          halfDayEnd: false,
        },
        march,
      ).size,
    ).toBe(0);
  });

  it("handles 29 February in a leap year", () => {
    expect(
      absenceDaysInRange(
        {
          startDate: "2028-02-28",
          endDate: "2028-03-01",
          halfDayStart: false,
          halfDayEnd: false,
        },
        { ...monthPeriodRange("2028-02") },
      ),
    ).toBe(2);
  });

  it("splitting a request by month adds up to the request's working days", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1500 }),
        fc.integer({ min: 0, max: 120 }),
        fc.boolean(),
        fc.boolean(),
        fc.uniqueArray(fc.integer({ min: 0, max: 200 }), { maxLength: 10 }),
        (offset, length, halfDayStart, halfDayEnd, holidayOffsets) => {
          const startDate = addDays("2025-01-01", offset);
          const endDate = addDays(startDate, length);
          const holidays = holidayOffsets.map((n) => addDays(startDate, n));
          const span = { startDate, endDate, halfDayStart, halfDayEnd };
          let total = 0;
          let month = startDate.slice(0, 7);
          for (;;) {
            total += absenceDaysInRange(span, {
              ...monthPeriodRange(month),
              holidays,
            });
            if (month === endDate.slice(0, 7)) break;
            month = addDays(monthPeriod(month).endDate, 1).slice(0, 7);
          }
          const whole = calculateWorkingDays({
            startDate,
            endDate,
            halfDayStart,
            halfDayEnd,
            holidays,
          }).totalWorkingDays;
          expect(total).toBe(whole);
        },
      ),
    );
  });
});

describe("plannedWorkingDates (RPT-001)", () => {
  it("keeps working days while employed, minus holidays", () => {
    expect(
      plannedWorkingDates({
        startDate: "2026-03-02",
        endDate: "2026-03-13",
        holidays: ["2026-03-12"],
        employmentPeriods: [
          { start: "2026-03-01", end: "2026-03-04" },
          { start: "2026-03-11", end: null },
        ],
      }),
    ).toEqual([
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
      "2026-03-11",
      "2026-03-13",
    ]);
  });

  it("treats unknown employment as employed every day", () => {
    expect(
      plannedWorkingDates({
        startDate: "2026-03-07",
        endDate: "2026-03-09",
        employmentPeriods: null,
      }),
    ).toEqual(["2026-03-09"]);
  });
});

function monthPeriodRange(month: string) {
  const { startDate, endDate } = monthPeriod(month);
  return { rangeStart: startDate, rangeEnd: endDate };
}

describe("summarizeAbsences (RPT-001)", () => {
  const staff = (count: number, departmentId: string | null, prefix = "e") =>
    Array.from({ length: count }, (_, index) => ({
      employeeId: `${prefix}${departmentId ?? "none"}${index}`,
      departmentId,
      plannedDays: 20,
    }));

  it("computes the rate and the category split", () => {
    const employees = staff(10, "d1");
    const summary = summarizeAbsences(
      employees,
      [
        { employeeId: employees[0]!.employeeId, category: "vacation", days: 5 },
        { employeeId: employees[1]!.employeeId, category: "sick", days: 2.5 },
        { employeeId: "outsider", category: "sick", days: 9 },
      ],
      { minGroupSize: 5 },
    );
    expect(summary.plannedDays).toBe(200);
    expect(summary.absentDays).toBe(7.5);
    expect(summary.absenceRatePercent).toBe(3.75);
    expect(summary.byCategory).toMatchObject({ vacation: 5, sick: 2.5 });
    expect(summary.byDepartment).toEqual([
      {
        departmentId: "d1",
        employees: 10,
        suppressed: false,
        plannedDays: 200,
        absentDays: 7.5,
        absenceRatePercent: 3.75,
      },
    ]);
  });

  it("suppresses small departments and one more when only one is small", () => {
    const summary = summarizeAbsences(
      [...staff(6, "big"), ...staff(5, "mid"), ...staff(2, "tiny")],
      [],
      { minGroupSize: 5 },
    );
    const byId = Object.fromEntries(
      summary.byDepartment.map((row) => [row.departmentId, row]),
    );
    expect(byId["tiny"]).toMatchObject({ suppressed: true, absentDays: null });
    expect(byId["mid"]).toMatchObject({ suppressed: true, plannedDays: null });
    expect(byId["big"]).toMatchObject({ suppressed: false, plannedDays: 120 });
  });

  it("hides the category split of an organization below the threshold", () => {
    const summary = summarizeAbsences(
      staff(3, null),
      [{ employeeId: "enone0", category: "sick", days: 1 }],
      { minGroupSize: 5 },
    );
    expect(summary.byCategory).toBeNull();
    expect(summary.absentDays).toBe(1);
  });

  it("caps each employee's absences at their planned days", () => {
    const summary = summarizeAbsences(
      [{ employeeId: "a", departmentId: null, plannedDays: 4 }],
      [
        { employeeId: "a", category: "vacation", days: 4 },
        { employeeId: "a", category: "sick", days: 4 },
      ],
      { minGroupSize: 1 },
    );
    expect(summary.absenceRatePercent).toBe(100);
    expect(summary.byCategory).toMatchObject({ vacation: 2, sick: 2 });
  });

  it("never leaves exactly one suppressed department and keeps rates in range", () => {
    const department = fc.constantFrom("a", "b", "c", "d", null);
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            departmentId: department,
            plannedDays: fc.integer({ min: 0, max: 23 }),
            absent: fc.integer({ min: 0, max: 46 }).map((n) => n / 2),
          }),
          { maxLength: 40 },
        ),
        fc.integer({ min: 1, max: 6 }),
        (people, minGroupSize) => {
          const employees = people.map((person, index) => ({
            employeeId: `e${index}`,
            departmentId: person.departmentId,
            plannedDays: person.plannedDays,
          }));
          const entries = people.map((person, index) => ({
            employeeId: `e${index}`,
            category: "sick" as const,
            days: person.absent,
          }));
          const summary = summarizeAbsences(employees, entries, {
            minGroupSize,
          });
          const rows = summary.byDepartment;
          const suppressed = rows.filter((row) => row.suppressed);
          if (rows.length > 1) expect(suppressed.length).not.toBe(1);
          for (const row of rows) {
            if (row.employees < minGroupSize) expect(row.suppressed).toBe(true);
            if (row.suppressed) expect(row.absentDays).toBeNull();
            else {
              expect(row.absenceRatePercent).toBeGreaterThanOrEqual(0);
              expect(row.absenceRatePercent).toBeLessThanOrEqual(100);
            }
          }
          expect(summary.absentDays).toBeLessThanOrEqual(summary.plannedDays);
          expect(rows.reduce((sum, row) => sum + row.employees, 0)).toBe(
            employees.length,
          );
        },
      ),
    );
  });
});
