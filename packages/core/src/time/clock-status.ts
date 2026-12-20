import type { TimeEvent, TimeEventType } from "./events.js";
import { resolveCorrections } from "./resolve-corrections.js";

export type ClockStatus = "clocked_out" | "clocked_in" | "on_break";

export type ClockAction = Exclude<TimeEventType, "correction">;

/** The status an accepted clock action leaves the employee in. */
export const CLOCK_STATUS_AFTER: Readonly<Record<ClockAction, ClockStatus>> = {
  clock_in: "clocked_in",
  break_start: "on_break",
  break_end: "clocked_in",
  clock_out: "clocked_out",
};

/**
 * Clock actions that are valid from each status (TIM-001, TIM-010). A second
 * clock-in, a break outside work or ending a break that never started would
 * leave the legal record with a session that has no end, so they are refused.
 * Leaving straight from a break is allowed: the clock-out closes the break.
 */
const ALLOWED: Readonly<Record<ClockStatus, readonly ClockAction[]>> = {
  clocked_out: ["clock_in"],
  clocked_in: ["break_start", "clock_out"],
  on_break: ["break_end", "clock_out"],
};

/**
 * Whether `action` is a valid next punch for an employee in `status`.
 *
 * @example
 * isClockTransitionAllowed("on_break", "clock_in"); // => false
 * isClockTransitionAllowed("on_break", "break_end"); // => true
 */
export function isClockTransitionAllowed(
  status: ClockStatus,
  action: ClockAction,
): boolean {
  return ALLOWED[status].includes(action);
}

/**
 * The clock actions valid from `status`, in display order.
 *
 * @example
 * allowedClockActions("clocked_in"); // => ["break_start", "clock_out"]
 */
export function allowedClockActions(
  status: ClockStatus,
): readonly ClockAction[] {
  return ALLOWED[status];
}

/**
 * The employee's current clock status: what their latest effective event (by
 * the time it happened, after TIM-003 corrections replace the events they
 * reference) left them in. A correction that moves or retypes the latest
 * punch is therefore honoured. Same-instant events keep the order in which
 * they appear in `events` (callers pass stored order). Pass at least the
 * latest events and every event linked to them by corrections.
 *
 * @example
 * currentClockStatus([]); // => { status: "clocked_out", lastEvent: null }
 */
export function currentClockStatus(events: readonly TimeEvent[]): {
  status: ClockStatus;
  lastEvent: TimeEvent | null;
} {
  const order = new Map(events.map((event, index) => [event.id, index]));
  const effective = resolveCorrections(events).sort(
    (a, b) =>
      Date.parse(a.occurredAt) - Date.parse(b.occurredAt) ||
      (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
  );
  const lastEvent = effective.at(-1) ?? null;
  if (!lastEvent || lastEvent.eventType === "correction") {
    return { status: "clocked_out", lastEvent };
  }
  return { status: CLOCK_STATUS_AFTER[lastEvent.eventType], lastEvent };
}
