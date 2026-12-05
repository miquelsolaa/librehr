import type { AuthUser, ClockActionActor } from "@librehr/contracts";
import { ForbiddenError } from "../errors/index.js";

/** A queued action can outlive the session cookie that was active at the tap. */
export function requireMatchingClockActor(
  user: AuthUser,
  expected: ClockActionActor | undefined,
): void {
  if (
    expected &&
    (expected.userId !== user.id ||
      expected.organizationId !== user.organizationId)
  ) {
    throw new ForbiddenError({
      detail: "The active account does not match this clock action",
    });
  }
}
