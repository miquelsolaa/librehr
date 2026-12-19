import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  addDays,
  chargeableLeaveDays,
  validateLeaveRequest,
} from "../src/index.js";

// Finding 17: a leave type's countsWorkingDays and halfDaysAllowed flags
// decide what a request charges and whether half days are accepted (LEA-001).
describe("chargeableLeaveDays (LEA-001)", () => {
  it("charges calendar days, weekends and holidays included, when the type counts calendar days", () => {
    // 15 calendar days of marriage leave (ET 37.3.a), Monday to Monday.
    const result = chargeableLeaveDays({
      startDate: "2026-06-01",
      endDate: "2026-06-15",
      holidays: new Set(["2026-06-08"]),
      countsWorkingDays: false,
    });
    expect(result.totalWorkingDays).toBe(15);
  });

  it("charges working days minus holidays by default", () => {
    const result = chargeableLeaveDays({
      startDate: "2026-06-01",
      endDate: "2026-06-15",
      holidays: new Set(["2026-06-08"]),
    });
    expect(result.totalWorkingDays).toBe(10);
  });

  it("counts a leap day as a calendar day", () => {
    const result = chargeableLeaveDays({
      startDate: "2028-02-27",
      endDate: "2028-03-01",
      countsWorkingDays: false,
    });
    expect(result.totalWorkingDays).toBe(4);
  });

  it("deducts half a day at either end in calendar mode too", () => {
    const result = chargeableLeaveDays({
      startDate: "2026-06-06",
      endDate: "2026-06-07",
      halfDayStart: true,
      halfDayEnd: true,
      countsWorkingDays: false,
    });
    expect(result.totalWorkingDays).toBe(1);
  });

  it("never charges fewer calendar days than working days", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 800 }),
        fc.integer({ min: 0, max: 60 }),
        (offset, length) => {
          const startDate = addDays("2026-01-01", offset);
          const endDate = addDays(startDate, length);
          const calendar = chargeableLeaveDays({
            startDate,
            endDate,
            countsWorkingDays: false,
          }).totalWorkingDays;
          const working = chargeableLeaveDays({
            startDate,
            endDate,
          }).totalWorkingDays;
          expect(calendar).toBe(length + 1);
          expect(calendar).toBeGreaterThanOrEqual(working);
        },
      ),
    );
  });
});

describe("validateLeaveRequest with leave type rules (LEA-001)", () => {
  const base = {
    ledgerEntries: [],
    existingRequests: [],
    availableBalance: 30,
  };

  it("refuses half days when the type does not allow them", () => {
    const result = validateLeaveRequest({
      ...base,
      proposal: {
        startDate: "2026-06-01",
        endDate: "2026-06-02",
        halfDayEnd: true,
      },
      halfDaysAllowed: false,
    });
    expect(result).toMatchObject({
      valid: false,
      reason: "HALF_DAYS_NOT_ALLOWED",
    });
  });

  it("accepts full days on a type without half days", () => {
    const result = validateLeaveRequest({
      ...base,
      proposal: { startDate: "2026-06-01", endDate: "2026-06-02" },
      halfDaysAllowed: false,
    });
    expect(result).toMatchObject({ valid: true, requiredDays: 2 });
  });

  it("checks the balance against calendar days on a calendar-day type", () => {
    // 14 calendar days cost 14 days, not 10 working days.
    const result = validateLeaveRequest({
      ...base,
      availableBalance: 12,
      proposal: { startDate: "2026-07-06", endDate: "2026-07-19" },
      countsWorkingDays: false,
    });
    expect(result).toMatchObject({
      valid: false,
      reason: "INSUFFICIENT_BALANCE",
    });
    const ok = validateLeaveRequest({
      ...base,
      availableBalance: 14,
      proposal: { startDate: "2026-07-06", endDate: "2026-07-19" },
      countsWorkingDays: false,
    });
    expect(ok).toMatchObject({ valid: true, requiredDays: 14 });
  });
});
