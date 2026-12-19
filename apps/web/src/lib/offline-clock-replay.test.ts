import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueuedClockEvent } from "@/lib/offline-clock-queue";
import {
  classifyClockFailure,
  replayQueuedClockEvents,
  type ClockClient,
  type ClockQueueStore,
} from "@/lib/offline-clock-replay";

// TIM-001 / TIM-003: which refusals are final, and what the queue does with
// each kind. The store is in memory; the device store is IndexedDB.

const owner = {
  userId: "10000000-0000-4000-8000-000000000001",
  organizationId: "20000000-0000-4000-8000-000000000001",
};

function punch(
  minute: number,
  eventType: QueuedClockEvent["eventType"],
): QueuedClockEvent {
  const occurredAt = `2026-03-11T08:${String(minute).padStart(2, "0")}:00.000Z`;
  return { ...owner, id: `${occurredAt}:${eventType}`, eventType, occurredAt };
}

function memoryStore(events: QueuedClockEvent[]) {
  const queued = [...events];
  const refused: QueuedClockEvent[] = [];
  const take = (id: string) => {
    const index = queued.findIndex((e) => e.id === id);
    if (index >= 0) queued.splice(index, 1);
  };
  const store: ClockQueueStore = {
    list: () => Promise.resolve([...queued]),
    remove: (id) => Promise.resolve(take(id)),
    markRefused: (event) => {
      take(event.id);
      refused.push(event);
      return Promise.resolve();
    },
  };
  return { store, queued, refused };
}

/** "ok", a problem body as the API client throws it, or fetch's own Error. */
type Answer = "ok" | { status: number; code?: string } | Error;

/** A client answering each request with the next scripted answer. */
function client(clockAnswers: Answer[], correctionAnswers: Answer[] = []) {
  const clocked: (string | undefined)[] = [];
  const corrections: string[] = [];
  const reply = <T>(answers: Answer[]): Promise<T> => {
    const answer = answers.shift() ?? "ok";
    return answer === "ok"
      ? Promise.resolve({} as T)
      : // The API client rejects with the parsed problem body.
        Promise.reject(answer);
  };
  const api: ClockClient = {
    clock: (body) => {
      clocked.push(body.occurredAt);
      return reply(clockAnswers);
    },
    createTimeCorrection: (body) => {
      corrections.push(body.proposedOccurredAt);
      return reply(correctionAnswers);
    },
  };
  return { api, clocked, corrections };
}

void test("validation and state conflicts are permanent refusals", () => {
  for (const status of [400, 409, 422]) {
    assert.equal(classifyClockFailure({ status }), "permanent", `${status}`);
  }
});

void test("session, rate-limit and server errors are retryable", () => {
  for (const status of [401, 403, 404, 408, 429, 500, 501]) {
    assert.equal(classifyClockFailure({ status }), "retryable", `${status}`);
  }
  // A status nobody planned for must not set a punch aside.
  assert.equal(classifyClockFailure({ status: 418 }), "retryable");
  assert.equal(classifyClockFailure({}), "retryable");
});

void test("no answer and gateway errors mean the API is unreachable", () => {
  assert.equal(classifyClockFailure(new TypeError("fetch")), "unreachable");
  assert.equal(classifyClockFailure(undefined), "unreachable");
  for (const status of [502, 503, 504]) {
    assert.equal(classifyClockFailure({ status }), "unreachable", `${status}`);
  }
});

void test("accepted punches leave the queue in order", async () => {
  const { store, queued, refused } = memoryStore([
    punch(1, "clock_in"),
    punch(2, "clock_out"),
  ]);
  const { api, clocked } = client([]);
  assert.equal(await replayQueuedClockEvents(api, owner, "r", store), "done");
  assert.deepEqual(clocked, [
    "2026-03-11T08:01:00.000Z",
    "2026-03-11T08:02:00.000Z",
  ]);
  assert.equal(queued.length, 0);
  assert.equal(refused.length, 0);
});

void test("a permanently refused punch is set aside and later punches go out", async () => {
  const first = punch(1, "clock_in");
  const { store, queued, refused } = memoryStore([
    first,
    punch(2, "break_start"),
    punch(3, "break_end"),
  ]);
  const { api, clocked } = client([{ status: 409 }]);
  assert.equal(await replayQueuedClockEvents(api, owner, "r", store), "done");
  assert.equal(clocked.length, 3);
  assert.equal(queued.length, 0);
  // Kept for the person to see, never dropped.
  assert.deepEqual(refused, [first]);
});

void test("an invalid clock transition is final: set aside, never a correction", async () => {
  // The person clocked in on the kiosk while this device was offline.
  const stale = punch(1, "clock_in");
  const { store, queued, refused } = memoryStore([
    stale,
    punch(2, "clock_out"),
  ]);
  const { api, clocked, corrections } = client([
    { status: 409, code: "INVALID_CLOCK_TRANSITION" },
  ]);
  assert.equal(await replayQueuedClockEvents(api, owner, "r", store), "done");
  assert.equal(clocked.length, 2);
  assert.equal(corrections.length, 0);
  assert.equal(queued.length, 0);
  assert.deepEqual(refused, [stale]);
});

void test("a retryable refusal stops the replay and keeps every punch queued", async () => {
  const { store, queued, refused } = memoryStore([
    punch(1, "clock_in"),
    punch(2, "clock_out"),
  ]);
  const { api, clocked } = client([{ status: 401 }]);
  assert.equal(
    await replayQueuedClockEvents(api, owner, "r", store),
    "refused",
  );
  assert.equal(clocked.length, 1);
  assert.equal(queued.length, 2);
  assert.equal(refused.length, 0);
});

void test("an unreachable API stops the replay after the punches already sent", async () => {
  const { store, queued, refused } = memoryStore([
    punch(1, "clock_in"),
    punch(2, "clock_out"),
  ]);
  const { api } = client(["ok", new TypeError("Failed to fetch")]);
  assert.equal(
    await replayQueuedClockEvents(api, owner, "r", store),
    "unreachable",
  );
  assert.deepEqual(
    queued.map((e) => e.eventType),
    ["clock_out"],
  );
  assert.equal(refused.length, 0);
});

void test("a punch outside the clock window becomes a correction request", async () => {
  const { store, queued, refused } = memoryStore([punch(1, "clock_in")]);
  const { api, corrections } = client([
    { status: 422, code: "TIME_EVENT_OUT_OF_WINDOW" },
  ]);
  assert.equal(await replayQueuedClockEvents(api, owner, "r", store), "done");
  assert.deepEqual(corrections, ["2026-03-11T08:01:00.000Z"]);
  assert.equal(queued.length, 0);
  assert.equal(refused.length, 0);
});

void test("a correction refused for good sets the punch aside", async () => {
  const late = punch(1, "clock_in");
  const { store, queued, refused } = memoryStore([late]);
  const { api } = client(
    [{ status: 422, code: "TIME_EVENT_OUT_OF_WINDOW" }],
    [{ status: 409 }],
  );
  assert.equal(await replayQueuedClockEvents(api, owner, "r", store), "done");
  assert.equal(queued.length, 0);
  assert.deepEqual(refused, [late]);
});
