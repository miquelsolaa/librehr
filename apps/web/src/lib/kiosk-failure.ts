import { clockTransitionMessage } from "@/lib/clock-labels";
import { isAbortError, problemOf } from "@/lib/problem";

/** Why a kiosk punch was refused, and what the screen should do about it. */
export type KioskFailure =
  /** 409: the action does not fit the employee's status; the PIN was right. */
  | {
      kind: "transition";
      key: NonNullable<ReturnType<typeof clockTransitionMessage>>;
    }
  /** 401 INVALID_CREDENTIALS: unknown identifier or wrong PIN. */
  | { kind: "wrongPin" }
  /** 429: too many failed attempts; seconds to wait when the API said. */
  | { kind: "locked"; retryAfterSeconds: number | null }
  /** No answer at all: the tablet is offline or the API unreachable. */
  | { kind: "offline" }
  /** Any other 401 or a 403: the device session expired, was revoked or
   *  may no longer operate the kiosk. Nobody's PIN is at fault. */
  | { kind: "signedOut" }
  | { kind: "other" };

/**
 * TIM-010: classifies what a failed `POST /v1/time/kiosk/clock` threw, so
 * the kiosk names the real cause instead of blaming the PIN.
 *
 * @example
 * kioskFailure({ status: 429, code: "KIOSK_LOCKED", retryAfterSeconds: 30 })
 * // { kind: "locked", retryAfterSeconds: 30 }
 */
export function kioskFailure(err: unknown): KioskFailure {
  const transition = clockTransitionMessage(err);
  if (transition) return { kind: "transition", key: transition };
  const problem = problemOf(err) as {
    status?: unknown;
    code?: unknown;
    retryAfterSeconds?: unknown;
  } | null;
  if (problem === null) {
    return isAbortError(err) ? { kind: "other" } : { kind: "offline" };
  }
  const { status, code } = problem;
  if (status === 401 && code === "INVALID_CREDENTIALS") {
    return { kind: "wrongPin" };
  }
  if (status === 429) {
    const seconds = problem.retryAfterSeconds;
    return {
      kind: "locked",
      retryAfterSeconds:
        typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
          ? Math.ceil(seconds)
          : null,
    };
  }
  if (status === 401 || status === 403) return { kind: "signedOut" };
  return { kind: "other" };
}
