import { TIME_EXPORT_MAX_ATTEMPTS } from "../queues/time.export.js";
import type { QueueName } from "./enqueue.js";

/**
 * pg-boss retry settings of one queue (seconds). pg-boss's own defaults are
 * 2 retries with no delay, so a database restart, failover or deadlock used
 * up every attempt within seconds.
 */
export interface QueueRetry {
  retryLimit: number;
  retryDelay: number;
  retryBackoff: boolean;
  /** Cap of the backoff delay; null when there is no backoff. */
  retryDelayMax: number | null;
}

/**
 * Per-organization periodic jobs and queued email: 6 retries, about 1, 2, 4
 * ... 32 minutes apart (pg-boss adds jitter), capped at an hour. That rides
 * out a Postgres restart or a short SMTP outage; a job that still fails is
 * re-driven by a later scheduler tick (lib/enqueued-index.ts).
 */
const PATIENT: QueueRetry = {
  retryLimit: 6,
  retryDelay: 60,
  retryBackoff: true,
  retryDelayMax: 3600,
};

/**
 * Sweeps that run every minute (or every 15 minutes): the next run is the
 * retry. A retrying job would also hold the queue's singleton key and make
 * pg-boss skip the next scheduled run.
 */
const NEXT_RUN: QueueRetry = {
  retryLimit: 0,
  retryDelay: 0,
  retryBackoff: false,
  retryDelayMax: null,
};

export const QUEUE_RETRY: Record<QueueName, QueueRetry> = {
  "email.send": PATIENT,
  "leave.accrue": PATIENT,
  "time.close-day": PATIENT,
  "retention.enforce": PATIENT,
  "retention.sweep-global": PATIENT,
  "audit.verify-chain": PATIENT,
  // A requester is waiting: TIME_EXPORT_MAX_ATTEMPTS runs in all, 30 s to
  // 5 min apart, then the export is marked failed and they are told.
  "time.export": {
    retryLimit: TIME_EXPORT_MAX_ATTEMPTS - 1,
    retryDelay: 30,
    retryBackoff: true,
    retryDelayMax: 300,
  },
  "scheduler.tick": NEXT_RUN,
  "notice.email.dispatch": NEXT_RUN,
  "webhook.dispatch": NEXT_RUN,
  "time.export.dispatch": NEXT_RUN,
  "time.export.cleanup": NEXT_RUN,
};

/** Options for `createQueue`: pg-boss refuses a delay cap without backoff. */
export function createRetryOptions(retry: QueueRetry): {
  retryLimit: number;
  retryDelay: number;
  retryBackoff: boolean;
  retryDelayMax?: number;
} {
  const { retryDelayMax, ...rest } = retry;
  return retryDelayMax === null ? rest : { ...rest, retryDelayMax };
}
