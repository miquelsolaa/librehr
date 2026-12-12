import {
  enqueue,
  prepareJob,
  type JobSender,
  type QueueName,
} from "./enqueue.js";

/** Job states that mean "this period was already enqueued": all but cancelled. */
const ENQUEUED_STATES = new Set([
  "created",
  "retry",
  "active",
  "completed",
  "failed",
]);

/** The subset of PgBoss the dispatcher uses, so it can be faked in tests. */
export interface SchedulerBoss extends JobSender {
  findJobs(
    name: string,
    options: { key?: string; limit?: number },
  ): Promise<ReadonlyArray<{ state: string; singletonKey?: string | null }>>;
}

/**
 * Most jobs of one queue read in a single `findJobs` call to learn which
 * periods are already enqueued. Finished jobs are kept 3 days, so a queue
 * holds about four jobs per organization; beyond this many the dispatcher
 * falls back to one lookup per period rather than trust a truncated list.
 */
export const ENQUEUED_INDEX_LIMIT = 20_000;

/**
 * The singleton keys pg-boss already holds per queue (any state but
 * cancelled), loaded with one `findJobs` per queue the first time a tick has
 * a due job for it, instead of one lookup per organization and period.
 *
 * Job rows are pg-boss's own bookkeeping, not tenant tables, so listing them
 * across organizations crosses no RLS boundary. One instance serves one tick.
 */
export class EnqueuedIndex {
  /** null: the queue holds too many jobs to list; look each key up. */
  private readonly keys = new Map<QueueName, Set<string> | null>();

  constructor(
    private readonly boss: SchedulerBoss,
    private readonly limit = ENQUEUED_INDEX_LIMIT,
  ) {}

  /**
   * Enqueues a job unless pg-boss still holds one with its singleton key in
   * any state but cancelled. Returns false when it was already enqueued.
   */
  async enqueueOnce(queue: QueueName, payload: object): Promise<boolean> {
    const { singletonKey: key } = prepareJob(queue, payload);
    const known = await this.load(queue);
    if (known ? known.has(key) : await this.lookUp(queue, key)) return false;
    const sent = (await enqueue(this.boss, queue, payload)) !== null;
    // Sent, or rejected as a duplicate: pg-boss holds the key either way.
    known?.add(key);
    return sent;
  }

  private async load(queue: QueueName): Promise<Set<string> | null> {
    const cached = this.keys.get(queue);
    if (cached !== undefined) return cached;
    const jobs = await this.boss.findJobs(queue, { limit: this.limit });
    const keys =
      jobs.length < this.limit
        ? new Set(
            jobs.flatMap((j) =>
              ENQUEUED_STATES.has(j.state) && j.singletonKey
                ? [j.singletonKey]
                : [],
            ),
          )
        : null;
    this.keys.set(queue, keys);
    return keys;
  }

  private async lookUp(queue: QueueName, key: string): Promise<boolean> {
    const existing = await this.boss.findJobs(queue, { key });
    return existing.some((j) => ENQUEUED_STATES.has(j.state));
  }
}
