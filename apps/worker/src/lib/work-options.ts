import type { QueueName } from "./enqueue.js";

export interface QueueWorkOptions {
  /** Jobs fetched per poll and handed to `processBatch`, which runs them in order. */
  batchSize: number;
  /** Polling workers this process runs for the queue; each takes its own batch. */
  localConcurrency: number;
}

/**
 * One job at a time: what pg-boss 12 does when `work()` is given neither
 * option (`batchSize` 1, `localConcurrency` 1). Written out so the choice is
 * visible and a change of pg-boss defaults cannot alter it.
 */
const SERIAL: QueueWorkOptions = { batchSize: 1, localConcurrency: 1 };

/**
 * How many jobs of each queue one worker process runs at once.
 *
 * Only `email.send` runs in parallel: its jobs are independent, touch no
 * tenant table, and spend their time waiting on the SMTP server, so one slow
 * delivery should not hold back every other message.
 *
 * Every other queue stays serial in this process. Their handlers append to
 * hash chains (the audit log, per organization) or to append-only ledgers,
 * take their own advisory locks, and hold a connection of the worker's small
 * pool for a whole organization's run; running several at once would trade
 * that pool and lock contention for little gain. `batchSize` stays 1 as well:
 * a fetched job's expiry clock starts at fetch, so a batch would let the jobs
 * waiting behind a slow one expire and be delivered twice.
 *
 * Scale out by running more worker processes; the `exclusive` queue policy
 * and the handlers' own locks hold across processes.
 */
export const QUEUE_WORK_OPTIONS: Record<QueueName, QueueWorkOptions> = {
  "email.send": { batchSize: 1, localConcurrency: 4 },
  "notice.email.dispatch": SERIAL,
  // One sweep at a time; the sweep itself sends a few deliveries in parallel.
  "webhook.dispatch": SERIAL,
  "leave.accrue": SERIAL,
  "time.close-day": SERIAL,
  "retention.enforce": SERIAL,
  "retention.sweep-global": SERIAL,
  "audit.verify-chain": SERIAL,
  "scheduler.tick": SERIAL,
  "time.export": SERIAL,
  "time.export.dispatch": SERIAL,
  "time.export.cleanup": SERIAL,
};
