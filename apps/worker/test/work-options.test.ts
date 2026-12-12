import { describe, expect, it } from "vitest";
import { QUEUES, type QueueName } from "../src/lib/enqueue.js";
import { QUEUE_WORK_OPTIONS } from "../src/lib/work-options.js";

describe("QUEUE_WORK_OPTIONS", () => {
  const queues = Object.keys(QUEUES) as QueueName[];

  it("sets explicit options for every queue", () => {
    expect(Object.keys(QUEUE_WORK_OPTIONS).sort()).toEqual([...queues].sort());
    for (const queue of queues) {
      const { batchSize, localConcurrency } = QUEUE_WORK_OPTIONS[queue];
      expect(Number.isInteger(batchSize) && batchSize >= 1, queue).toBe(true);
      expect(
        Number.isInteger(localConcurrency) && localConcurrency >= 1,
        queue,
      ).toBe(true);
    }
  });

  it("runs only email in parallel; ledger and chain jobs stay serial", () => {
    for (const queue of queues) {
      const expected =
        queue === "email.send"
          ? { batchSize: 1, localConcurrency: 4 }
          : { batchSize: 1, localConcurrency: 1 };
      expect(QUEUE_WORK_OPTIONS[queue], queue).toEqual(expected);
    }
  });
});
