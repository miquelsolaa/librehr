import { describe, it, expect, vi } from "vitest";
import { QUEUES, QUEUE_POLICY, type QueueName } from "../src/lib/enqueue.js";
import {
  QUEUE_RETENTION,
  ensureQueues,
  type QueueAdmin,
} from "../src/lib/queue-setup.js";
import { QUEUE_RETRY, type QueueRetry } from "../src/lib/queue-retry.js";
import { TIME_EXPORT_MAX_ATTEMPTS } from "../src/queues/time.export.js";

type Existing = Record<
  string,
  { policy?: string } & typeof QUEUE_RETENTION & Partial<QueueRetry>
>;

function fakeBoss(existing: Existing) {
  const admin: QueueAdmin = {
    getQueue: vi.fn(async (name: string) => {
      const q = existing[name];
      return q ? { name, ...q } : null;
    }),
    createQueue: vi.fn(async () => undefined),
    updateQueue: vi.fn(async () => undefined),
  };
  return admin;
}

const queueNames = Object.keys(QUEUES) as QueueName[];

/** Every queue as the current release creates it. */
function upToDate(): Existing {
  const existing: Existing = {};
  for (const name of queueNames) {
    existing[name] = {
      policy: QUEUE_POLICY,
      ...QUEUE_RETENTION,
      ...QUEUE_RETRY[name],
    };
  }
  return existing;
}

describe("ensureQueues", () => {
  it("creates missing queues with the expected policy, retention and retries", async () => {
    const boss = fakeBoss({});
    const warn = vi.fn();
    await ensureQueues(boss, { warn });
    expect(boss.createQueue).toHaveBeenCalledTimes(queueNames.length);
    for (const name of queueNames) {
      const { retryDelayMax, ...retry } = QUEUE_RETRY[name];
      expect(boss.createQueue).toHaveBeenCalledWith(name, {
        policy: QUEUE_POLICY,
        ...QUEUE_RETENTION,
        ...retry,
        ...(retryDelayMax === null ? {} : { retryDelayMax }),
      });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns, naming the queue and the remediation, when an existing queue has another policy", async () => {
    const existing = upToDate();
    existing["email.send"] = { ...existing["email.send"]!, policy: "standard" };
    const boss = fakeBoss(existing);
    const warn = vi.fn();

    await ensureQueues(boss, { warn });

    expect(boss.createQueue).not.toHaveBeenCalled();
    expect(boss.updateQueue).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        queue: "email.send",
        actualPolicy: "standard",
        expectedPolicy: QUEUE_POLICY,
        remediation: expect.stringContaining("upgrading.md"),
      }),
    );
  });

  it("applies the retention settings to existing queues that differ", async () => {
    const existing = upToDate();
    existing["leave.accrue"] = {
      ...existing["leave.accrue"]!,
      retentionSeconds: 1_209_600,
      deleteAfterSeconds: 604_800,
    };
    const boss = fakeBoss(existing);

    await ensureQueues(boss, { warn: vi.fn() });

    expect(boss.updateQueue).toHaveBeenCalledTimes(1);
    expect(boss.updateQueue).toHaveBeenCalledWith("leave.accrue", {
      ...QUEUE_RETENTION,
      ...QUEUE_RETRY["leave.accrue"],
    });
  });

  it("brings queues created with pg-boss's immediate retries in line (audit 29)", async () => {
    const existing = upToDate();
    // What earlier releases created: pg-boss defaults, no delay, no backoff.
    const legacy = { retryLimit: 2, retryDelay: 0, retryBackoff: false };
    existing["time.close-day"] = {
      ...existing["time.close-day"]!,
      ...legacy,
      retryDelayMax: null,
    };
    existing["notice.email.dispatch"] = {
      ...existing["notice.email.dispatch"]!,
      ...legacy,
      retryDelayMax: null,
    };
    const boss = fakeBoss(existing);

    await ensureQueues(boss, { warn: vi.fn() });

    expect(boss.updateQueue).toHaveBeenCalledTimes(2);
    expect(boss.updateQueue).toHaveBeenCalledWith("time.close-day", {
      ...QUEUE_RETENTION,
      retryLimit: 6,
      retryDelay: 60,
      retryBackoff: true,
      retryDelayMax: 3600,
    });
    expect(boss.updateQueue).toHaveBeenCalledWith("notice.email.dispatch", {
      ...QUEUE_RETENTION,
      retryLimit: 0,
      retryDelay: 0,
      retryBackoff: false,
      retryDelayMax: null,
    });
  });

  it("retries every periodic job with backoff and keeps the export attempt budget", () => {
    for (const name of [
      "leave.accrue",
      "time.close-day",
      "retention.enforce",
      "retention.sweep-global",
      "audit.verify-chain",
      "email.send",
    ] as const) {
      expect(QUEUE_RETRY[name]).toMatchObject({
        retryBackoff: true,
        retryLimit: expect.any(Number),
      });
      expect(QUEUE_RETRY[name].retryDelay).toBeGreaterThan(0);
      expect(QUEUE_RETRY[name].retryLimit).toBeGreaterThanOrEqual(5);
    }
    expect(QUEUE_RETRY["time.export"].retryLimit + 1).toBe(
      TIME_EXPORT_MAX_ATTEMPTS,
    );
  });
});
