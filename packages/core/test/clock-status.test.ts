import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  CLOCK_STATUS_AFTER,
  allowedClockActions,
  currentClockStatus,
  isClockTransitionAllowed,
  type ClockAction,
  type ClockStatus,
} from "../src/time/clock-status.js";
import type { TimeEvent, TimeEventType } from "../src/time/events.js";

let n = 0;
const event = (
  eventType: TimeEventType,
  occurredAt: string,
  extra: Partial<TimeEvent> = {},
): TimeEvent => {
  n += 1;
  return {
    id: `c${n}`,
    organizationId: "org",
    employeeId: "emp",
    eventType,
    occurredAt,
    recordedAt: extra.recordedAt ?? occurredAt,
    source: "kiosk",
    actorId: "user",
    prevHash: null,
    hash: `h${n}`,
    ...extra,
  };
};

describe("clock transitions (TIM-001, TIM-010)", () => {
  it.each<[ClockStatus, ClockAction, boolean]>([
    ["clocked_out", "clock_in", true],
    ["clocked_out", "clock_out", false],
    ["clocked_out", "break_start", false],
    ["clocked_out", "break_end", false],
    ["clocked_in", "clock_in", false],
    ["clocked_in", "break_start", true],
    ["clocked_in", "break_end", false],
    ["clocked_in", "clock_out", true],
    ["on_break", "clock_in", false],
    ["on_break", "break_start", false],
    ["on_break", "break_end", true],
    ["on_break", "clock_out", true],
  ])("from %s, %s is allowed: %s", (status, action, allowed) => {
    expect(isClockTransitionAllowed(status, action)).toBe(allowed);
  });

  it("only allows actions whose result is a different status, except leaving from a break", () => {
    for (const status of ["clocked_out", "clocked_in", "on_break"] as const) {
      for (const action of allowedClockActions(status)) {
        expect(CLOCK_STATUS_AFTER[action]).not.toBe(status);
      }
    }
  });

  it("never lets accepted punches open a second session (property)", () => {
    const actions: ClockAction[] = [
      "clock_in",
      "clock_out",
      "break_start",
      "break_end",
    ];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...actions)), (attempts) => {
        let status: ClockStatus = "clocked_out";
        let open = 0;
        for (const action of attempts) {
          if (!isClockTransitionAllowed(status, action)) continue;
          if (action === "clock_in") open += 1;
          if (action === "clock_out") open -= 1;
          status = CLOCK_STATUS_AFTER[action];
          expect(open === 0 || open === 1).toBe(true);
          expect(status === "clocked_out").toBe(open === 0);
        }
      }),
    );
  });
});

describe("currentClockStatus", () => {
  it("is clocked out without events", () => {
    expect(currentClockStatus([])).toEqual({
      status: "clocked_out",
      lastEvent: null,
    });
  });

  it("follows the latest punch by time", () => {
    const events = [
      event("clock_in", "2026-11-02T08:00:00Z"),
      event("break_start", "2026-11-02T12:00:00Z"),
    ];
    expect(currentClockStatus(events).status).toBe("on_break");
    expect(
      currentClockStatus([
        ...events,
        event("break_end", "2026-11-02T12:30:00Z"),
      ]).status,
    ).toBe("clocked_in");
  });

  it("honours a correction that retypes the latest punch", () => {
    const wrong = event("clock_in", "2026-11-02T17:00:00Z");
    const fixed = event("clock_out", "2026-11-02T17:00:00Z", {
      refEventId: wrong.id,
      recordedAt: "2026-11-02T18:00:00Z",
      source: "manual",
    });
    const events = [event("clock_in", "2026-11-02T08:00:00Z"), wrong, fixed];
    expect(currentClockStatus(events)).toMatchObject({
      status: "clocked_out",
      lastEvent: { id: fixed.id, eventType: "clock_out" },
    });
  });

  it("honours a correction that moves the latest punch earlier", () => {
    const out = event("clock_out", "2026-11-02T17:00:00Z");
    const moved = event("correction", "2026-11-02T07:00:00Z", {
      refEventId: out.id,
      recordedAt: "2026-11-02T18:00:00Z",
      source: "manual",
    });
    const events = [event("clock_in", "2026-11-02T08:00:00Z"), out, moved];
    expect(currentClockStatus(events).status).toBe("clocked_in");
  });
});
