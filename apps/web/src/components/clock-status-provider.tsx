"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import type { ClockRequest, ClockStatusResponse } from "@librehr/contracts";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import {
  AUTH_STORAGE_KEY,
  STATUS_AFTER,
  createQueuedClockEvent,
  sameClockOwner,
} from "../../public/offline-clock/storage.js";
import {
  cacheOfflineClockStatus,
  forgetRefusedOfflineClockStatus,
} from "@/lib/offline-clock-status";
import {
  enqueueClockEvent,
  listQueuedClockEvents,
  listRefusedClockEvents,
  removeQueuedClockEvent,
  type QueuedClockEvent,
} from "@/lib/offline-clock-queue";
import { clockTransitionMessage } from "@/lib/clock-labels";
import { isOffline, ownerOfSession, sameOwner } from "@/lib/clock-owner";
import {
  isOutOfWindow,
  isUnreachable,
  replayQueuedClockEvents,
  type ReplayOutcome,
} from "@/lib/offline-clock-replay";

export type ClockEventType = ClockRequest["eventType"];

type ClockStatus = ClockStatusResponse["status"];

export interface ClockStatusValue {
  /**
   * `null` while unknown: loading, or after a failure until re-checked. With
   * actions queued offline, the status they lead to.
   */
  status: ClockStatus | null;
  lastEvent: ClockStatusResponse["lastEvent"];
  /** Start of the current stretch (working or on break), if any. */
  since: string | null;
  loading: boolean;
  /**
   * Which request failed last; cleared by a successful status check.
   * `conflict`: the API refused the action as invalid for the current status
   * (changed on another device or the kiosk); the status was re-checked.
   */
  error: "status" | "action" | "conflict" | null;
  /** A clock action is in flight. */
  pending: boolean;
  /** Clock actions kept on this device until the API has them (TIM-001). */
  queued: readonly QueuedClockEvent[];
  /** Outcome of the last attempt to send `queued`; null while sending. */
  sync: ReplayOutcome | null;
  /**
   * Clock actions the API refused for good. They are not on the time record
   * and are never dropped silently: the person discards each one or asks
   * for a correction (TIM-001, TIM-003).
   */
  notRecorded: readonly QueuedClockEvent[];
  /** Removes a not-recorded clock action from this device. */
  discard: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
  /** Records a clock event, or queues it offline. `true` when kept. */
  act: (eventType: ClockEventType) => Promise<boolean>;
}

const ClockStatusContext = React.createContext<ClockStatusValue | null>(null);

const RETRY_MS = 60_000;

/**
 * One clock state for the whole app shell (TIM-001). Every clock control reads
 * from here, so clocking in from one place can never leave another control
 * offering a stale action on the legal time record.
 */
export function ClockStatusProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const t = useTranslations("timeTracking");
  const [status, setStatus] = React.useState<ClockStatus | null>(null);
  const [lastEvent, setLastEvent] =
    React.useState<ClockStatusValue["lastEvent"]>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<ClockStatusValue["error"]>(null);
  const [pending, setPending] = React.useState(false);
  const [queued, setQueued] = React.useState<QueuedClockEvent[]>([]);
  const [notRecorded, setNotRecorded] = React.useState<QueuedClockEvent[]>([]);
  const [sync, setSync] = React.useState<ReplayOutcome | null>("done");
  const correctionReason = t("offlineCorrectionReason");
  const snapshotRequest = React.useRef(0);

  const loadQueue = React.useCallback(async () => {
    const owner = ownerOfSession();
    const [list, refused] = owner
      ? await Promise.all([
          listQueuedClockEvents(owner).catch(() => []),
          listRefusedClockEvents(owner).catch(() => []),
        ])
      : [[], []];
    if (!sameOwner(owner, ownerOfSession())) return [];
    setQueued(list);
    setNotRecorded(refused);
    return list;
  }, []);

  const discard = React.useCallback(
    async (id: string) => {
      await removeQueuedClockEvent(id);
      await loadQueue();
    },
    [loadQueue],
  );

  const flushQueue = React.useCallback(async () => {
    const owner = ownerOfSession();
    if (!owner || isOffline()) return;
    if ((await loadQueue()).length === 0 || !sameOwner(owner, ownerOfSession()))
      return;
    setSync(null);
    const outcome = await replayQueuedClockEvents(
      getApiClient(),
      owner,
      correctionReason,
    ).catch((): ReplayOutcome => "unreachable");
    if (sameOwner(owner, ownerOfSession())) {
      setSync(outcome);
      await loadQueue();
    }
  }, [loadQueue, correctionReason]);

  const loadStatus = React.useCallback(async () => {
    const owner = ownerOfSession();
    const requestId = ++snapshotRequest.current;
    // The identity check can finish after a later status refresh or punch.
    const snapshotOwner = () =>
      snapshotRequest.current === requestId ? ownerOfSession() : null;
    try {
      const res = await getApiClient().getClockStatus();
      if (!sameOwner(owner, ownerOfSession())) return false;
      setStatus(res.status);
      setLastEvent(res.lastEvent ?? null);
      if (owner && sameClockOwner(owner, snapshotOwner())) {
        void cacheOfflineClockStatus(owner, res.status, snapshotOwner);
      }
      return true;
    } catch (error) {
      if (!sameOwner(owner, ownerOfSession())) return false;
      if (snapshotRequest.current === requestId) {
        forgetRefusedOfflineClockStatus(error);
      }
      setStatus(null);
      setLastEvent(null);
      return false;
    }
  }, []);

  const refresh = React.useCallback(async () => {
    // TIM-008: auditors have no own time record; nothing shows a clock to them.
    if (getStoredSession()?.role === "auditor") {
      setStatus(null);
      setLastEvent(null);
      setError(null);
      setLoading(false);
      return;
    }
    if (!getStoredSession()) {
      setStatus(null);
      setLastEvent(null);
      setError("status");
      setLoading(false);
      return;
    }
    // Offline, the last known status plus the queue is the best knowledge.
    if (isOffline()) {
      await loadQueue();
      setLoading(false);
      return;
    }
    setLoading(true);
    await flushQueue();
    if (await loadStatus()) setError(null);
    else setError((current) => (current === "action" ? current : "status"));
    setLoading(false);
  }, [flushQueue, loadQueue, loadStatus]);

  const act = React.useCallback(
    async (eventType: ClockEventType) => {
      const owner = ownerOfSession();
      if (!owner) {
        setStatus(null);
        setError("action");
        return false;
      }
      setPending(true);
      setError(null);
      // The tap's instant is the event's time and its idempotency key, so a
      // punch whose response was lost can be resent without a second event.
      const occurredAt = new Date().toISOString();
      const keep = async () => {
        await enqueueClockEvent(
          createQueuedClockEvent(owner, eventType, occurredAt),
        );
        await loadQueue();
        setSync("unreachable");
      };
      try {
        // Actions already waiting go first, so the record keeps its order.
        if (isOffline() || (await loadQueue()).length > 0) {
          await keep();
          await flushQueue();
          if (!isOffline()) await loadStatus();
          return true;
        }
        let kept = false;
        try {
          await getApiClient().clock({
            eventType,
            occurredAt,
            expectedActor: owner,
          });
        } catch (err) {
          if (isUnreachable(err)) {
            await keep();
            kept = true;
          } else if (isOutOfWindow(err)) {
            // The device clock is off and nothing was recorded, so the
            // server's own time is used instead.
            await getApiClient().clock({ eventType, expectedActor: owner });
          } else if (clockTransitionMessage(err)) {
            // Nothing was recorded: show the real status and say why.
            if (!(await loadStatus())) setError("status");
            else setError("conflict");
            return false;
          } else {
            throw err;
          }
        }
        if (!kept && !(await loadStatus())) setError("status");
        return true;
      } catch {
        // Neither recorded nor kept: offer no action until the status is
        // checked again.
        setStatus(null);
        setLastEvent(null);
        setError("action");
        return false;
      } finally {
        setPending(false);
      }
    },
    [flushQueue, loadQueue, loadStatus],
  );

  React.useEffect(() => {
    void refresh();
    // A tab left open overnight must not offer yesterday's action.
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const onOnline = () => void refresh();
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== AUTH_STORAGE_KEY) return;
      setStatus(null);
      setLastEvent(null);
      setQueued([]);
      setNotRecorded([]);
      void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    window.addEventListener("storage", onStorage);
    return () => {
      snapshotRequest.current++;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("storage", onStorage);
    };
  }, [refresh]);

  // The browser may report "online" while the API is still out of reach, so
  // waiting actions are retried on a timer as well.
  const hasQueue = queued.length > 0;
  React.useEffect(() => {
    if (!hasQueue) return;
    const id = window.setInterval(() => void refresh(), RETRY_MS);
    return () => window.clearInterval(id);
  }, [hasQueue, refresh]);

  const value = React.useMemo<ClockStatusValue>(() => {
    const last = queued.at(-1);
    const effective = last ? STATUS_AFTER[last.eventType] : status;
    const since = last
      ? effective === "clocked_out"
        ? null
        : last.occurredAt
      : status && status !== "clocked_out"
        ? (lastEvent?.occurredAt ?? null)
        : null;
    return {
      status: effective,
      lastEvent,
      since,
      loading,
      error: last ? null : error,
      pending,
      queued,
      sync,
      notRecorded,
      discard,
      refresh,
      act,
    };
  }, [
    status,
    lastEvent,
    loading,
    error,
    pending,
    queued,
    sync,
    notRecorded,
    discard,
    refresh,
    act,
  ]);

  return (
    <ClockStatusContext.Provider value={value}>
      {children}
    </ClockStatusContext.Provider>
  );
}

export function useClockStatus(): ClockStatusValue {
  const value = React.useContext(ClockStatusContext);
  if (!value) {
    throw new Error("useClockStatus must be used inside <ClockStatusProvider>");
  }
  return value;
}
