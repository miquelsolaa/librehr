import { isFutureBeyondClockWindow } from "@librehr/core";
import { TimeCorrectionInFutureError } from "../errors/index.js";

/**
 * TIM-003: refuses a correction time later than now plus the clock
 * tolerance, when it is submitted and again when it is approved (any pending
 * row, whatever wrote it, is checked against the clock at decision time).
 */
export function assertCorrectionNotInFuture(
  proposedOccurredAt: Date,
  clockToleranceMs: number,
  now: Date = new Date(),
): void {
  if (isFutureBeyondClockWindow(proposedOccurredAt, now, clockToleranceMs))
    throw new TimeCorrectionInFutureError();
}
