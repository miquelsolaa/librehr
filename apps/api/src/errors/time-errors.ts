import { AppError } from "./app-error.js";

/**
 * RFC 9457 problem type for a clock time outside the server tolerance. A
 * relative URI reference, resolved against the API origin (RFC 9457 3.1.1).
 */
export const TIME_EVENT_OUT_OF_WINDOW_TYPE =
  "/problems/time-event-out-of-window";

/**
 * A direct clock event whose `occurredAt` is too far from the server clock
 * (TIM-002). Backdated or future-dated punches must be filed as corrections,
 * which a manager approves while the original record stays visible (TIM-003).
 */
export class TimeEventOutOfWindowError extends AppError {
  constructor(toleranceMs: number) {
    const seconds = Math.round(toleranceMs / 1000);
    super({
      status: 422,
      type: TIME_EVENT_OUT_OF_WINDOW_TYPE,
      title: "Time event out of window",
      code: "TIME_EVENT_OUT_OF_WINDOW",
      detail: `occurredAt must be within ${seconds} seconds of the server time. To record a different time, submit a correction request (POST /v1/time/corrections) for approval.`,
    });
  }
}

/**
 * A clock action that is invalid for the employee's current clock status
 * (TIM-001, TIM-010), such as a clock-in while on a break or a break that
 * never started being ended. Recording it would leave a session without an
 * end on the legal record, so nothing is stored. `currentStatus` and
 * `attempted` let the client explain the refusal; an offline queue treats
 * the 409 as final.
 */
export class InvalidClockTransitionError extends AppError {
  constructor(currentStatus: string, attempted: string) {
    super({
      status: 409,
      title: "Invalid clock action",
      code: "INVALID_CLOCK_TRANSITION",
      detail: `A ${attempted} punch is not valid while ${currentStatus}. Nothing was recorded.`,
      extensions: { currentStatus, attempted },
    });
  }
}

/**
 * A correction whose proposed time is later than the server clock plus the
 * clock tolerance (TIM-003). Refused when submitted and again when approved:
 * a future punch would stay the employee's latest event, and so decide
 * their clock status, until that time comes. Nothing is stored.
 */
export class TimeCorrectionInFutureError extends AppError {
  constructor() {
    super({
      status: 422,
      title: "Correction in the future",
      code: "CORRECTION_IN_FUTURE",
      detail:
        "proposedOccurredAt is in the future. A correction can only record a time that has already passed.",
    });
  }
}
