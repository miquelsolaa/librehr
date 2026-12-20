import {
  ClockActionActorSchema,
  ClockStatusResponseSchema,
  type ClockStatusResponse,
} from "@librehr/contracts";
import { getApiClient } from "@/lib/api-client";
import {
  OFFLINE_CLOCK_STATUS_KEY,
  sameClockOwner,
} from "../../public/offline-clock/storage.js";
import type { QueueOwner } from "@/lib/offline-clock-queue";

const SNAPSHOT_LIFETIME_MS = 24 * 60 * 60 * 1000;

/**
 * How long a server confirmation of the account is reused. The status is
 * refreshed in bursts (every tab focus, reconnect and punch), and each
 * refresh used to ask `/v1/me` again. Anything that could change the answer
 * (sign-in, sign-out, a refused request) clears the confirmation at once.
 */
export const IDENTITY_FRESH_MS = 5 * 60 * 1000;

let confirmedIdentity: (QueueOwner & { at: number }) | null = null;

export function clearOfflineClockStatus() {
  confirmedIdentity = null;
  try {
    globalThis.localStorage.removeItem(OFFLINE_CLOCK_STATUS_KEY);
  } catch {
    // The browser may have disabled storage.
  }
}

export function forgetRefusedOfflineClockStatus(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error.status === 401 || error.status === 403 || error.status === 404)
  ) {
    clearOfflineClockStatus();
  }
}

export async function cacheOfflineClockStatus(
  owner: QueueOwner,
  status: ClockStatusResponse["status"],
  activeOwner: () => QueueOwner | null,
) {
  if (!("serviceWorker" in navigator)) return;
  try {
    const recentlyConfirmed =
      confirmedIdentity !== null &&
      sameClockOwner(owner, confirmedIdentity) &&
      Date.now() - confirmedIdentity.at < IDENTITY_FRESH_MS;
    if (!recentlyConfirmed) {
      // The offline screen is prepared only for the account the server says
      // is signed in, never from the cached profile alone.
      const { user } = await getApiClient().getMe();
      if (!sameClockOwner(owner, activeOwner())) return;
      if (
        user.role === "auditor" ||
        user.id !== owner.userId ||
        user.organizationId !== owner.organizationId
      ) {
        clearOfflineClockStatus();
        return;
      }
      confirmedIdentity = {
        userId: owner.userId,
        organizationId: owner.organizationId,
        at: Date.now(),
      };
    }
    const actor = ClockActionActorSchema.parse(owner);
    const confirmedStatus =
      ClockStatusResponseSchema.shape.status.parse(status);
    globalThis.localStorage.setItem(
      OFFLINE_CLOCK_STATUS_KEY,
      JSON.stringify({
        ...actor,
        status: confirmedStatus,
        expiresAt: Date.now() + SNAPSHOT_LIFETIME_MS,
      }),
    );
  } catch (error) {
    if (sameClockOwner(owner, activeOwner()))
      forgetRefusedOfflineClockStatus(error);
    return;
  }

  // Registration is an enhancement. A failed install cannot serve the shell
  // and a browser that blocks it can still use the already-open clock.
  void navigator.serviceWorker
    .register("/offline-clock-sw.js", { updateViaCache: "none" })
    .catch(() => undefined);
}
