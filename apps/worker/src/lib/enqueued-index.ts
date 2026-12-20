import {
  enqueue,
  prepareJob,
  type JobSender,
  type QueueName,
} from "./enqueue.js";

/** Job states that settle a period: queued, running, retrying or done. */
const LIVE_OR_DONE_STATES = new Set([
  "created",
  "retry",
  "active",
  "completed",
]);

/**
 * Most jobs one period gets. A job that still fails after its pg-boss retries
 * (lib/queue-retry.ts) is sent again by a later tick inside the catch-up
 * window, up to this many jobs in all, so a transient outage does not skip a
 * period (audit 29) and a period that always fails does not loop.
 */
export const MAX_JOBS_PER_PERIOD = 3;

/** What pg-boss holds for one singleton key (cancelled jobs are ignored). */
interface PeriodState {
  settled: boolean;
  failed: number;
}

function isEnqueued(state: PeriodState | undefined): boolean {
  return (
    state !== undefined &&
    (state.settled || state.failed >= MAX_JOBS_PER_PERIOD)
  );
}

function addJob(
  periods: Map<string, PeriodState>,
  key: string,
  jobState: string,
): void {
  const period = periods.get(key) ?? { settled: false, failed: 0 };
  if (LIVE_OR_DONE_STATES.has(jobState)) period.settled = true;
  else if (jobState === "failed") period.failed++;
  periods.set(key, period);
}

function summarize(
  jobs: ReadonlyArray<{ state: string; singletonKey?: string | null }>,
): Map<string, PeriodState> {
  const periods = new Map<string, PeriodState>();
  for (const job of jobs) {
    if (job.singletonKey) addJob(periods, job.singletonKey, job.state);
  }
  return periods;
}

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
  private readonly keys = new Map<QueueName, Map<string, PeriodState> | null>();

  constructor(
    private readonly boss: SchedulerBoss,
    private readonly limit = ENQUEUED_INDEX_LIMIT,
  ) {}

  /**
   * Enqueues a job unless pg-boss holds one with its singleton key that is
   * queued, running, retrying or completed, or already holds
   * {@link MAX_JOBS_PER_PERIOD} failed ones. Cancelled jobs are ignored, so
   * an operator can have a period re-run. Returns false when it was already
   * enqueued.
   */
  async enqueueOnce(queue: QueueName, payload: object): Promise<boolean> {
    const { singletonKey: key } = prepareJob(queue, payload);
    const known = await this.load(queue);
    const enqueued = known
      ? isEnqueued(known.get(key))
      : await this.lookUp(queue, key);
    if (enqueued) return false;
    const sent = (await enqueue(this.boss, queue, payload)) !== null;
    // Sent, or rejected as a duplicate: pg-boss holds a live job either way.
    if (known) addJob(known, key, "created");
    return sent;
  }

  private async load(
    queue: QueueName,
  ): Promise<Map<string, PeriodState> | null> {
    const cached = this.keys.get(queue);
    if (cached !== undefined) return cached;
    const jobs = await this.boss.findJobs(queue, { limit: this.limit });
    const periods = jobs.length < this.limit ? summarize(jobs) : null;
    this.keys.set(queue, periods);
    return periods;
  }

  private async lookUp(queue: QueueName, key: string): Promise<boolean> {
    const existing = await this.boss.findJobs(queue, { key });
    return isEnqueued(
      summarize(existing.map((j) => ({ ...j, singletonKey: key }))).get(key),
    );
  }
}
