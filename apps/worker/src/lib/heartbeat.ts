import { rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Worker liveness (NFR-8 health/readiness). The worker has no HTTP port, so
 * it proves it is alive by touching a file after each successful check of the
 * database and pg-boss. The Docker HEALTHCHECK (apps/worker/healthcheck.mjs)
 * only reads the file's mtime: no tsx and no database connection per probe.
 * Keep the constants below in sync with healthcheck.mjs; a test runs that
 * script against these values.
 */

/** How often the worker checks the database and pg-boss. */
export const HEARTBEAT_INTERVAL_MS = 30_000;
/** Three missed beats: older than this, the worker is unhealthy. */
export const HEARTBEAT_MAX_AGE_MS = 90_000;
/** A ping that has not answered by then counts as failed. */
export const HEARTBEAT_PING_TIMEOUT_MS = 10_000;
/** Default heartbeat path; override with WORKER_HEARTBEAT_FILE. */
export const DEFAULT_HEARTBEAT_FILE = path.join(
  os.tmpdir(),
  "librehr-worker-heartbeat",
);

/**
 * Whether a heartbeat written at `mtimeMs` still counts as alive at `nowMs`.
 *
 * @example
 * isHeartbeatFresh(now - 30_000, now); // true
 * isHeartbeatFresh(now - 120_000, now); // false
 * isHeartbeatFresh(null, now); // false: never written
 */
export function isHeartbeatFresh(
  mtimeMs: number | null,
  nowMs: number,
  maxAgeMs: number = HEARTBEAT_MAX_AGE_MS,
): boolean {
  if (mtimeMs === null || !Number.isFinite(mtimeMs)) return false;
  return nowMs - mtimeMs < maxAgeMs;
}

/**
 * Follows pg-boss's lifecycle events. pg-boss is started before this is
 * called; it reports itself not running once it emits `stopped`. An `error`
 * event alone (for example a failed maintenance query) does not stop it, and
 * a lost database is caught by the ping instead.
 */
export function trackQueueRunning(boss: {
  on(event: "stopped", listener: () => void): unknown;
}): () => boolean {
  let running = true;
  boss.on("stopped", () => {
    running = false;
  });
  return () => running;
}

export interface HeartbeatLogger {
  info(obj: object): void;
  warn(obj: object): void;
}

export interface HeartbeatDeps {
  /** A trivial query on the worker's pool, e.g. `SELECT 1`. */
  ping: () => Promise<unknown>;
  isQueueRunning: () => boolean;
  /** Updates the heartbeat file's mtime. */
  touch: () => Promise<void>;
  logger: HeartbeatLogger;
  pingTimeoutMs?: number;
}

export interface Heartbeat {
  /** Runs one check; true when the file was touched. */
  beat(): Promise<boolean>;
  /** Beats now, then every `intervalMs`, skipping a beat while one is running. */
  start(intervalMs?: number): void;
  stop(): void;
}

type FailureReason = "database" | "queue" | "heartbeat_file";

class HeartbeatTimeoutError extends Error {
  readonly code = "TIMEOUT";
}

/** Only an error code reaches the logs: driver messages can carry the URL. */
function errorCode(err: unknown): string {
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === "string" && code.length <= 32) return code;
  }
  return "UNKNOWN";
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new HeartbeatTimeoutError()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createHeartbeat(deps: HeartbeatDeps): Heartbeat {
  const pingTimeoutMs = deps.pingTimeoutMs ?? HEARTBEAT_PING_TIMEOUT_MS;
  let healthy = true;
  let inFlight = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  // Log transitions only, so a long outage does not log every 30 s.
  const fail = (reason: FailureReason, code?: string): false => {
    if (healthy) {
      deps.logger.warn({
        msg: "Worker heartbeat failed: the container healthcheck will report unhealthy",
        reason,
        ...(code ? { code } : {}),
      });
    }
    healthy = false;
    return false;
  };

  const beat = async (): Promise<boolean> => {
    if (!deps.isQueueRunning()) return fail("queue");
    try {
      await withTimeout(deps.ping(), pingTimeoutMs);
    } catch (err) {
      return fail("database", errorCode(err));
    }
    try {
      await deps.touch();
    } catch (err) {
      return fail("heartbeat_file", errorCode(err));
    }
    if (!healthy) deps.logger.info({ msg: "Worker heartbeat recovered" });
    healthy = true;
    return true;
  };

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      await beat();
    } finally {
      inFlight = false;
    }
  };

  return {
    beat,
    start(intervalMs = HEARTBEAT_INTERVAL_MS) {
      if (timer) return;
      void tick();
      timer = setInterval(() => void tick(), intervalMs);
      // The heartbeat alone must not keep the process alive on shutdown.
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}

/** Touches the heartbeat file; its mtime is what the healthcheck reads. */
export function touchHeartbeatFile(file: string): () => Promise<void> {
  return () => writeFile(file, `${Date.now()}\n`);
}

/**
 * Removes a heartbeat left by a previous process. The file lives in the
 * container's /tmp, which survives a restart, so without this a freshly
 * restarted worker could report healthy before its queues are registered.
 */
export async function clearHeartbeatFile(file: string): Promise<void> {
  await rm(file, { force: true });
}
