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

export function clearOfflineClockStatus() {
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
