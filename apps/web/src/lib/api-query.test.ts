import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createQueryRunner,
  shareRequest,
  type QueryOutcome,
} from "./api-query";
import { isAbortError, problemOf, statusOf, toApiQueryError } from "./problem";

/** A promise settled by the test, standing in for a slow request. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets promise callbacks that are already queued run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

let nextKey = 0;
const freshKey = () => `test-${nextKey++}`;

test("problemOf reads the problem body and ignores thrown Errors", () => {
  assert.deepEqual(problemOf({ status: 404, code: "NOT_FOUND" }), {
    status: 404,
    code: "NOT_FOUND",
  });
  assert.equal(problemOf(new TypeError("Failed to fetch")), null);
  assert.equal(problemOf("boom"), null);
  assert.equal(problemOf(null), null);
});

test("statusOf returns only numeric statuses", () => {
  assert.equal(statusOf({ status: 401 }), 401);
  assert.equal(statusOf({ status: "401" }), undefined);
  assert.equal(statusOf(new Error("offline")), undefined);
});

test("toApiQueryError types a problem body and a network failure", () => {
  assert.deepEqual(
    toApiQueryError({
      type: "about:blank",
      title: "Forbidden",
      status: 403,
      code: "FORBIDDEN",
      traceId: "not-for-the-ui",
    }),
    { kind: "problem", status: 403, code: "FORBIDDEN", title: "Forbidden" },
  );
  assert.deepEqual(toApiQueryError(new TypeError("Failed to fetch")), {
    kind: "network",
  });
});

test("isAbortError recognises a cancelled request", () => {
  const controller = new AbortController();
  controller.abort();
  assert.equal(isAbortError(controller.signal.reason), true);
  assert.equal(isAbortError(new Error("other")), false);
  assert.equal(isAbortError({ status: 500 }), false);
});

test("requests in flight for the same key are sent once", async () => {
  const key = freshKey();
  const gate = deferred<string>();
  let calls = 0;
  const fetcher = () => {
    calls++;
    return gate.promise;
  };
  const first = shareRequest(key, fetcher);
  const second = shareRequest(key, fetcher);
  await settle();
  assert.equal(calls, 1);
  gate.resolve("me");
  assert.equal(await first.promise, "me");
  assert.equal(await second.promise, "me");

  // Once settled, the next caller gets a fresh request.
  const third = shareRequest(key, () => Promise.resolve("again"));
  assert.equal(await third.promise, "again");
});

test("a shared request is aborted only when nobody waits for it", async () => {
  const key = freshKey();
  let signal: AbortSignal | undefined;
  const fetcher = (s: AbortSignal) => {
    signal = s;
    return new Promise<never>((_, reject) => {
      s.addEventListener("abort", () => reject(s.reason));
    });
  };
  const first = shareRequest(key, fetcher);
  const second = shareRequest(key, fetcher);
  await settle();
  first.release();
  first.release();
  assert.equal(signal?.aborted, false);
  second.release();
  assert.equal(signal?.aborted, true);
  await assert.rejects(second.promise, isAbortError);
});

test("the runner reports only the latest request", async () => {
  const outcomes: Array<[QueryOutcome<string>, string]> = [];
  const runner = createQueryRunner<string>((outcome, key) =>
    outcomes.push([outcome, key]),
  );
  const slow = deferred<string>();
  const slowKey = freshKey();
  const fastKey = freshKey();
  runner.run(slowKey, () => slow.promise);
  await settle();
  runner.run(fastKey, () => Promise.resolve("new"));
  await settle();
  slow.resolve("old");
  await settle();
  assert.deepEqual(outcomes, [[{ status: "success", data: "new" }, fastKey]]);
});

test("the runner aborts the request it replaces or cancels", async () => {
  const signals: AbortSignal[] = [];
  const hang = (signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<string>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  };
  const outcomes: QueryOutcome<string>[] = [];
  const runner = createQueryRunner<string>((outcome) => outcomes.push(outcome));
  runner.run(freshKey(), hang);
  await settle();
  runner.run(freshKey(), hang);
  await settle();
  assert.equal(signals[0]?.aborted, true);
  assert.equal(signals[1]?.aborted, false);
  runner.cancel();
  await settle();
  assert.equal(signals[1]?.aborted, true);
  // Neither the replaced nor the cancelled request is reported as an error.
  assert.deepEqual(outcomes, []);
});

test("a refetch of a key still in flight joins it instead of resending", async () => {
  const key = freshKey();
  const gate = deferred<string>();
  let calls = 0;
  const outcomes: QueryOutcome<string>[] = [];
  const runner = createQueryRunner<string>((outcome) => outcomes.push(outcome));
  const fetcher = () => {
    calls++;
    return gate.promise;
  };
  runner.run(key, fetcher);
  await settle();
  runner.run(key, fetcher);
  await settle();
  gate.resolve("once");
  await settle();
  assert.equal(calls, 1);
  assert.deepEqual(outcomes, [{ status: "success", data: "once" }]);
});

test("the runner reports a failure as a typed error", async () => {
  const outcomes: QueryOutcome<string>[] = [];
  const runner = createQueryRunner<string>((outcome) => outcomes.push(outcome));
  runner.run(freshKey(), () =>
    Promise.reject({
      status: 401,
      title: "Unauthorized",
      code: "UNAUTHORIZED",
    }),
  );
  await settle();
  runner.run(freshKey(), () =>
    Promise.reject(new TypeError("Failed to fetch")),
  );
  await settle();
  assert.deepEqual(outcomes, [
    {
      status: "error",
      error: {
        kind: "problem",
        status: 401,
        code: "UNAUTHORIZED",
        title: "Unauthorized",
      },
    },
    { status: "error", error: { kind: "network" } },
  ]);
});
