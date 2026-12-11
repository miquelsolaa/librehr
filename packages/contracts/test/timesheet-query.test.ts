import { describe, expect, it } from "vitest";
import { TIMESHEET_MAX_DAYS, TimesheetQuerySchema } from "../src/time.js";

// The timesheet is computed day by day, so an unbounded range let any
// signed-in employee keep the API busy (year 0001 to 9999).
describe("TimesheetQuerySchema range", () => {
  const parse = (startDate: string, endDate: string) =>
    TimesheetQuerySchema.safeParse({ startDate, endDate });

  it("accepts a single day and a full leap year", () => {
    expect(parse("2026-03-01", "2026-03-01").success).toBe(true);
    expect(parse("2024-01-01", "2024-12-31").success).toBe(true);
    expect(TIMESHEET_MAX_DAYS).toBe(366);
  });

  it("rejects a range longer than 366 days", () => {
    expect(parse("2024-01-01", "2025-01-01").success).toBe(false);
    expect(parse("0001-01-01", "9999-12-31").success).toBe(false);
  });

  it("rejects an end before the start", () => {
    expect(parse("2026-03-02", "2026-03-01").success).toBe(false);
  });

  it("rejects strings that are not calendar dates", () => {
    expect(parse("2026-13-45", "2026-13-46").success).toBe(false);
    expect(parse("2026-02-30", "2026-03-01").success).toBe(false);
  });
});
