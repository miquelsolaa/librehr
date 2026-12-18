import { getStoredSession } from "@/lib/auth";
import { sameClockOwner } from "../../public/offline-clock/storage.js";

/**
 * The account whose own clock the app shell shows (TIM-001), or null when
 * signed out or for an auditor, who has no time record (TIM-008).
 */
export function ownerOfSession() {
  const session = getStoredSession();
  return session && session.role !== "auditor"
    ? { userId: session.userId, organizationId: session.organizationId }
    : null;
}

export type ClockOwner = ReturnType<typeof ownerOfSession>;

/** Same clock owner, where two "nobody" values also match. */
export function sameOwner(left: ClockOwner, right: ClockOwner): boolean {
  return left === right || sameClockOwner(left, right);
}

/** True when the browser reports no network at all. */
export const isOffline = () =>
  typeof navigator !== "undefined" && navigator.onLine === false;
