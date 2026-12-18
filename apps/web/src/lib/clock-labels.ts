import { INVALID_CLOCK_TRANSITION } from "@librehr/contracts";
import { problemOf } from "@/lib/problem";

/** `timeTracking` message keys of each clock action. */
export const CLOCK_ACTION_LABEL = {
  clock_in: "clockIn",
  clock_out: "clockOut",
  break_start: "startBreak",
  break_end: "endBreak",
} as const;

/** `timeTracking` message keys of each clock status. */
export const CLOCK_STATUS_LABEL = {
  clocked_in: "statusClockedIn",
  on_break: "statusOnBreak",
  clocked_out: "statusClockedOut",
} as const;

const TRANSITION_MESSAGE = {
  clocked_in: "transitionClockedIn",
  on_break: "transitionOnBreak",
  clocked_out: "transitionClockedOut",
} as const;

export type ClockActionLabelKey =
  (typeof CLOCK_ACTION_LABEL)[keyof typeof CLOCK_ACTION_LABEL];

/** Label key of a clock event type, or null for an unknown one. */
export function clockActionLabel(
  eventType: string,
): ClockActionLabelKey | null {
  return eventType in CLOCK_ACTION_LABEL
    ? CLOCK_ACTION_LABEL[eventType as keyof typeof CLOCK_ACTION_LABEL]
    : null;
}

/**
 * TIM-001/TIM-010: when the API refused a punch as invalid for the current
 * clock status (409 `INVALID_CLOCK_TRANSITION`), the message key that tells
 * the person what to do instead; null for any other failure.
 */
export function clockTransitionMessage(
  err: unknown,
):
  | (typeof TRANSITION_MESSAGE)[keyof typeof TRANSITION_MESSAGE]
  | "actionFailed"
  | null {
  const problem = problemOf(err) as {
    status?: unknown;
    code?: unknown;
    currentStatus?: unknown;
  } | null;
  if (problem?.status !== 409 || problem.code !== INVALID_CLOCK_TRANSITION) {
    return null;
  }
  const status = problem.currentStatus;
  return typeof status === "string" && status in TRANSITION_MESSAGE
    ? TRANSITION_MESSAGE[status as keyof typeof TRANSITION_MESSAGE]
    : "actionFailed";
}
