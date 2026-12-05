import { describe, it, expect } from "vitest";
import {
  calculateHeadcountMetrics,
  generateIcsCalendar,
} from "../src/index.js";

describe("Milestone M5 Core Domain Logic (RPT-001, RPT-002, LEA-009)", () => {
  it("counts departures on the last day as leavers outside closing headcount", () => {
    const metrics = calculateHeadcountMetrics(
      [{ id: "one", hireDate: "2025-01-01", terminationDate: "2026-12-31" }],
      "2026-01-01",
      "2026-12-31",
    );
    expect(metrics.startingHeadcount).toBe(1);
    expect(metrics.endingHeadcount).toBe(0);
    expect(metrics.leaversCount).toBe(1);
    expect(metrics.netChange).toBe(-1);
  });
  it("calculates accurate headcount metrics and turnover rates", () => {
    const employees = [
      { id: "e1", hireDate: "2025-01-01" }, // existing
      { id: "e2", hireDate: "2025-06-01" }, // existing
      { id: "e3", hireDate: "2026-02-15" }, // joined in period
      { id: "e4", hireDate: "2025-03-01", terminationDate: "2026-03-31" }, // leaver in period
    ];

    const metrics = calculateHeadcountMetrics(
      employees,
      "2026-01-01",
      "2026-06-30",
    );

    expect(metrics.startingHeadcount).toBe(3); // e1, e2, e4
    expect(metrics.endingHeadcount).toBe(3); // e1, e2, e3 (e4 left)
    expect(metrics.joinersCount).toBe(1); // e3
    expect(metrics.leaversCount).toBe(1); // e4
    expect(metrics.netChange).toBe(0);
    expect(metrics.turnoverRatePercent).toBe(33.33); // (1 / 3) * 100
  });

  it("generates valid RFC 5545 iCalendar feed", () => {
    const events = [
      {
        uid: "event-1",
        summary: "Maria - Vacation",
        startDateStr: "2026-07-01",
        endDateStr: "2026-07-05",
        description: "Approved summer leave",
      },
    ];

    const ics = generateIcsCalendar("LibreHR Team Calendar", events);

    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("VERSION:2.0");
    expect(ics).toContain("X-WR-CALNAME:LibreHR Team Calendar");
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("UID:event-1");
    expect(ics).toContain("DTSTART;VALUE=DATE:20260701");
    expect(ics).toContain("DTEND;VALUE=DATE:20260706"); // non-inclusive end date
    expect(ics).toContain("SUMMARY:Maria - Vacation");
    expect(ics).toContain("END:VCALENDAR");
  });
});
