import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClock } from "@librehr/testing";
import {
  HEARTBEAT_MAX_AGE_MS,
  clearHeartbeatFile,
  createHeartbeat,
  isHeartbeatFresh,
  trackQueueRunning,
} from "../src/lib/heartbeat.js";

// NFR-8 (health/readiness): the container healthcheck must reflect whether the
// worker can still reach Postgres and pg-boss, not merely that PID 1 exists.

describe("isHeartbeatFresh", () => {
  const clock = new FakeClock(new Date("2026-11-28T10:00:00Z"));

  it("is healthy when the heartbeat was just written", () => {
    const written = clock.now().getTime();
    clock.advanceByMs(30_000);
    expect(isHeartbeatFresh(written, clock.now().getTime())).toBe(true);
  });

  it("is unhealthy once the heartbeat is older than the maximum age", () => {
    const written = clock.now().getTime();
    clock.advanceByMs(HEARTBEAT_MAX_AGE_MS - 1);
    expect(isHeartbeatFresh(written, clock.now().getTime())).toBe(true);
    clock.advanceByMs(1);
    expect(isHeartbeatFresh(written, clock.now().getTime())).toBe(false);
  });

  it("is unhealthy when no heartbeat was ever written", () => {
    expect(isHeartbeatFresh(null, clock.now().getTime())).toBe(false);
    expect(isHeartbeatFresh(Number.NaN, clock.now().getTime())).toBe(false);
  });
});

describe("trackQueueRunning", () => {
  it("reports pg-boss as stopped after its 'stopped' event", () => {
    const boss = new EventEmitter();
    // The worker registers its own error logger, as index.ts does.
    boss.on("error", () => {});
    const isRunning = trackQueueRunning(boss);
    expect(isRunning()).toBe(true);
    // An internal error alone does not mean pg-boss stopped working.
    boss.emit("error", new Error("transient"));
    expect(isRunning()).toBe(true);
    boss.emit("stopped");
    expect(isRunning()).toBe(false);
  });
});

describe("createHeartbeat", () => {
  const logger = { info: vi.fn(), warn: vi.fn() };

  beforeEach(() => {
    logger.info.mockReset();
    logger.warn.mockReset();
  });

  it("touches the heartbeat file after a successful ping", async () => {
    const touch = vi.fn(async () => {});
    const heartbeat = createHeartbeat({
      ping: async () => {},
      isQueueRunning: () => true,
      touch,
      logger,
    });
    await expect(heartbeat.beat()).resolves.toBe(true);
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it("stops touching the file when the database ping fails, and logs no error details", async () => {
    const touch = vi.fn(async () => {});
    let dbUp = true;
    const heartbeat = createHeartbeat({
      ping: async () => {
        if (!dbUp) {
          throw Object.assign(
            new Error("connect ECONNREFUSED postgres://u:secret@db/x"),
            { code: "ECONNREFUSED" },
          );
        }
      },
      isQueueRunning: () => true,
      touch,
      logger,
    });

    await heartbeat.beat();
    dbUp = false;
    await expect(heartbeat.beat()).resolves.toBe(false);
    await expect(heartbeat.beat()).resolves.toBe(false);
    expect(touch).toHaveBeenCalledTimes(1);

    // One warning per transition, carrying only a reason and an error code.
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).toContain("ECONNREFUSED");
    expect(logged).toContain("database");
    expect(logged).not.toContain("secret");

    dbUp = true;
    await expect(heartbeat.beat()).resolves.toBe(true);
    expect(touch).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it("fails when the ping hangs longer than the timeout", async () => {
    vi.useFakeTimers();
    try {
      const touch = vi.fn(async () => {});
      const heartbeat = createHeartbeat({
        ping: () => new Promise(() => {}),
        isQueueRunning: () => true,
        touch,
        logger,
        pingTimeoutMs: 1_000,
      });
      const result = heartbeat.beat();
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(result).resolves.toBe(false);
      expect(touch).not.toHaveBeenCalled();
      expect(JSON.stringify(logger.warn.mock.calls)).toContain("TIMEOUT");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops touching the file once pg-boss has stopped", async () => {
    const touch = vi.fn(async () => {});
    const ping = vi.fn(async () => {});
    const heartbeat = createHeartbeat({
      ping,
      isQueueRunning: () => false,
      touch,
      logger,
    });
    await expect(heartbeat.beat()).resolves.toBe(false);
    expect(touch).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.warn.mock.calls)).toContain("queue");
  });

  it("beats on an interval until stopped", async () => {
    vi.useFakeTimers();
    try {
      const touch = vi.fn(async () => {});
      const heartbeat = createHeartbeat({
        ping: async () => {},
        isQueueRunning: () => true,
        touch,
        logger,
      });
      heartbeat.start(30_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(touch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(touch).toHaveBeenCalledTimes(3);
      heartbeat.stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(touch).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

// The Docker HEALTHCHECK runs this plain-JS script (no tsx, no database
// connection per probe), so test the script itself.
describe("healthcheck.mjs", () => {
  const script = fileURLToPath(new URL("../healthcheck.mjs", import.meta.url));
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "librehr-heartbeat-test-"));
    file = path.join(dir, "heartbeat");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const probe = () =>
    spawnSync(process.execPath, [script], {
      env: { ...process.env, WORKER_HEARTBEAT_FILE: file },
      encoding: "utf-8",
    });

  const writeAged = (ageMs: number) => {
    fs.writeFileSync(file, "");
    const mtime = new Date(Date.now() - ageMs);
    fs.utimesSync(file, mtime, mtime);
  };

  it("exits 0 for a fresh heartbeat", () => {
    writeAged(1_000);
    expect(probe().status).toBe(0);
  });

  it("exits 1 for a heartbeat older than the maximum age", () => {
    // A few seconds past the limit, so the check does not depend on how long
    // the child process takes to start.
    writeAged(HEARTBEAT_MAX_AGE_MS + 5_000);
    expect(probe().status).toBe(1);
  });

  it("uses the same maximum age as the worker", () => {
    writeAged(HEARTBEAT_MAX_AGE_MS - 5_000);
    expect(probe().status).toBe(0);
  });

  it("reports unhealthy after start-up clears a fresh file left by a previous run", async () => {
    // /tmp survives a container restart: a heartbeat from the crashed process
    // must not make the new one look healthy before its queues are registered.
    writeAged(1_000);
    await clearHeartbeatFile(file);
    expect(fs.existsSync(file)).toBe(false);
    expect(probe().status).toBe(1);
    // Clearing again (no file) is not an error.
    await expect(clearHeartbeatFile(file)).resolves.toBeUndefined();
  });

  it("exits 1 when the heartbeat file is missing", () => {
    const result = probe();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("missing");
  });
});
