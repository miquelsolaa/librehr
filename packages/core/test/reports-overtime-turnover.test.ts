import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  addDays,
  leaverGroup,
  periodOvertime,
  summarizeOvertime,
  summarizeTurnover,
} from "../src/index.js";

describe("periodOvertime (RPT-001, RPT-002)", () => {
  const day = (date: string, worked: number, expectedHours = 8) => ({
    date,
    totalWorkedMinutes: worked,
    expectedHours,
  });

  it("nets the period: a long day offsets a short one", () => {
    expect(
      periodOvertime([day("2026-03-02", 600), day("2026-03-03", 420)]),
    ).toEqual({
      workedMinutes: 1020,
      expectedMinutes: 960,
      balanceMinutes: 60,
      overtimeMinutes: 60,
      undertimeMinutes: 0,
    });
  });

  it("removes expected hours on holidays and absence days", () => {
    const result = periodOvertime(
      [
        day("2026-03-02", 0),
        day("2026-03-03", 240),
        day("2026-03-04", 480),
        day("2026-03-05", 120),
      ],
      new Map([
        ["2026-03-02", 1],
        ["2026-03-03", 0.5],
        ["2026-03-05", 1],
      ]),
    );
    expect(result.expectedMinutes).toBe(720);
    // Work on a day off still counts.
    expect(result.workedMinutes).toBe(840);
    expect(result.overtimeMinutes).toBe(120);
  });

  it("keeps the balance identity and never raises expected time for days off", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            worked: fc.integer({ min: 0, max: 900 }),
            expected: fc.integer({ min: 0, max: 20 }).map((n) => n / 2),
            off: fc.constantFrom(0, 0.5, 1),
          }),
          { maxLength: 31 },
        ),
        (input) => {
          const days = input.map((item, index) => ({
            date: `2026-01-${String(index + 1).padStart(2, "0")}`,
            totalWorkedMinutes: item.worked,
            expectedHours: item.expected,
          }));
          const off = new Map(days.map((d, i) => [d.date, input[i]!.off]));
          const plain = periodOvertime(days);
          const result = periodOvertime(days, off);
          expect(result.overtimeMinutes - result.undertimeMinutes).toBe(
            result.workedMinutes - result.expectedMinutes,
          );
          expect(result.overtimeMinutes).toBeGreaterThanOrEqual(0);
          expect(result.undertimeMinutes).toBeGreaterThanOrEqual(0);
          expect(result.expectedMinutes).toBeLessThanOrEqual(
            plain.expectedMinutes,
          );
          expect(result.workedMinutes).toBe(plain.workedMinutes);
        },
      ),
    );
  });
});

describe("summarizeOvertime (RPT-001)", () => {
  it("never offsets one employee's overtime with another's undertime", () => {
    const summary = summarizeOvertime([
      periodOvertime([
        { date: "2026-03-02", totalWorkedMinutes: 600, expectedHours: 8 },
      ]),
      periodOvertime([
        { date: "2026-03-02", totalWorkedMinutes: 360, expectedHours: 8 },
      ]),
      null,
    ]);
    expect(summary).toEqual({
      employees: 3,
      employeesWithoutSchedule: 1,
      employeesWithOvertime: 1,
      workedMinutes: 960,
      expectedMinutes: 960,
      overtimeMinutes: 120,
      undertimeMinutes: 120,
    });
  });
});

describe("summarizeTurnover (RPT-001)", () => {
  it("groups termination reasons", () => {
    expect(leaverGroup("voluntary_resignation")).toBe("voluntary");
    expect(leaverGroup("dismissal_disciplinary")).toBe("involuntary");
    expect(leaverGroup("contract_expiry")).toBe("end_of_contract");
    expect(leaverGroup("retirement")).toBe("retirement");
    expect(leaverGroup("other")).toBe("other");
    expect(leaverGroup(undefined)).toBe("other");
  });

  it("splits leavers and computes the voluntary rate", () => {
    const summary = summarizeTurnover(
      [
        { id: "a", hireDate: "2024-01-01" },
        { id: "b", hireDate: "2024-01-01" },
        { id: "c", hireDate: "2024-01-01" },
        {
          id: "d",
          hireDate: "2024-01-01",
          terminationDate: "2026-02-28",
          terminationReason: "voluntary_resignation",
        },
        {
          id: "e",
          hireDate: "2024-01-01",
          terminationDate: "2025-12-31",
          terminationReason: "dismissal_objective",
        },
      ],
      "2026-01-01",
      "2026-12-31",
    );
    expect(summary.leaversCount).toBe(1);
    expect(summary.leaversByGroup).toEqual({
      voluntary: 1,
      involuntary: 0,
      end_of_contract: 0,
      retirement: 0,
      other: 0,
    });
    // Average headcount (4 + 3) / 2 = 3.5.
    expect(summary.voluntaryTurnoverRatePercent).toBe(28.57);
    expect(summary.turnoverRatePercent).toBe(28.57);
  });

  it("leaver groups always add up to the leavers count", () => {
    const reason = fc.constantFrom(
      "voluntary_resignation",
      "dismissal_objective",
      "contract_expiry",
      "retirement",
      "other",
      null,
    );
    const date = fc
      .integer({ min: 0, max: 1000 })
      .map((n) => addDays("2024-01-01", n));
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            hire: date,
            end: fc.option(date, { nil: null }),
            reason,
          }),
          { maxLength: 30 },
        ),
        (rows) => {
          const employees = rows
            .filter((row) => !row.end || row.end >= row.hire)
            .map((row, index) => ({
              id: `e${index}`,
              hireDate: row.hire,
              terminationDate: row.end,
              terminationReason: row.reason,
            }));
          const summary = summarizeTurnover(
            employees,
            "2025-01-01",
            "2025-12-31",
          );
          const grouped = Object.values(summary.leaversByGroup).reduce(
            (sum, n) => sum + n,
            0,
          );
          expect(grouped).toBe(summary.leaversCount);
          expect(summary.voluntaryTurnoverRatePercent).toBeLessThanOrEqual(
            summary.turnoverRatePercent,
          );
        },
      ),
    );
  });
});
