import { describe, expect, it } from "vitest";
import {
  UpdateOrganizationSchema,
  WorkingWeekSchema,
  type WorkingWeek,
} from "../src/org.js";

// ORG-001: the working-week template is seven ISO weekdays, each once, with
// hours in quarter-hour steps between 0 and 24.
const fullWeek: WorkingWeek = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
  weekday,
  hours: weekday <= 5 ? 8 : 0,
}));

describe("WorkingWeekSchema (ORG-001)", () => {
  it("accepts a full week with quarter-hour and zero-hour days", () => {
    const week = fullWeek.map((day) =>
      day.weekday === 5 ? { ...day, hours: 7.75 } : day,
    );
    expect(WorkingWeekSchema.safeParse(week).success).toBe(true);
  });

  it("rejects six or eight entries", () => {
    expect(WorkingWeekSchema.safeParse(fullWeek.slice(0, 6)).success).toBe(
      false,
    );
    expect(
      WorkingWeekSchema.safeParse([...fullWeek, { weekday: 1, hours: 0 }])
        .success,
    ).toBe(false);
  });

  it("rejects a duplicate weekday", () => {
    const week = fullWeek.map((day) =>
      day.weekday === 7 ? { ...day, weekday: 1 } : day,
    );
    expect(WorkingWeekSchema.safeParse(week).success).toBe(false);
  });

  it("rejects hours above 24", () => {
    const week = fullWeek.map((day) =>
      day.weekday === 1 ? { ...day, hours: 24.1 } : day,
    );
    expect(WorkingWeekSchema.safeParse(week).success).toBe(false);
  });

  it("rejects hours that are not a multiple of 0.25", () => {
    const week = fullWeek.map((day) =>
      day.weekday === 1 ? { ...day, hours: 8.1 } : day,
    );
    expect(WorkingWeekSchema.safeParse(week).success).toBe(false);
  });

  it("rejects weekdays outside 1..7 and negative hours", () => {
    const badWeekday = fullWeek.map((day) =>
      day.weekday === 1 ? { ...day, weekday: 0 } : day,
    );
    const negative = fullWeek.map((day) =>
      day.weekday === 1 ? { ...day, hours: -1 } : day,
    );
    expect(WorkingWeekSchema.safeParse(badWeekday).success).toBe(false);
    expect(WorkingWeekSchema.safeParse(negative).success).toBe(false);
  });

  it("is optional on the organization update", () => {
    expect(
      UpdateOrganizationSchema.safeParse({ workingWeek: fullWeek }).success,
    ).toBe(true);
    expect(
      UpdateOrganizationSchema.safeParse({ workingWeek: fullWeek.slice(1) })
        .success,
    ).toBe(false);
  });
});
