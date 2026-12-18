import assert from "node:assert/strict";
import { test } from "node:test";
import { kioskFailure } from "@/lib/kiosk-failure";

// TIM-010: a refused kiosk punch is explained by its real cause, so a
// lockout, an offline tablet or a signed-out device never blames the PIN.

void test("a wrong identifier or PIN", () => {
  assert.deepEqual(kioskFailure({ status: 401, code: "INVALID_CREDENTIALS" }), {
    kind: "wrongPin",
  });
});

void test("a lockout, with the wait when the API gives one", () => {
  assert.deepEqual(
    kioskFailure({ status: 429, code: "KIOSK_LOCKED", retryAfterSeconds: 42 }),
    { kind: "locked", retryAfterSeconds: 42 },
  );
  // The generic rate limit carries no wait in its body.
  assert.deepEqual(kioskFailure({ status: 429, code: "RATE_LIMIT_EXCEEDED" }), {
    kind: "locked",
    retryAfterSeconds: null,
  });
  for (const bad of [0, -3, "30", Number.NaN]) {
    assert.deepEqual(
      kioskFailure({
        status: 429,
        code: "KIOSK_LOCKED",
        retryAfterSeconds: bad,
      }),
      { kind: "locked", retryAfterSeconds: null },
    );
  }
});

void test("no answer at all is an offline tablet", () => {
  assert.deepEqual(kioskFailure(new TypeError("Failed to fetch")), {
    kind: "offline",
  });
});

void test("a cancelled request is not reported as offline", () => {
  const abort = new Error("aborted");
  abort.name = "AbortError";
  assert.deepEqual(kioskFailure(abort), { kind: "other" });
});

void test("an expired, revoked or unauthorised device session", () => {
  for (const problem of [
    { status: 401, code: "UNAUTHORIZED" },
    { status: 401 },
    { status: 403, code: "FORBIDDEN" },
  ]) {
    assert.deepEqual(kioskFailure(problem), { kind: "signedOut" });
  }
});

void test("a refused transition keeps its own message", () => {
  assert.deepEqual(
    kioskFailure({
      status: 409,
      code: "INVALID_CLOCK_TRANSITION",
      currentStatus: "on_break",
    }),
    { kind: "transition", key: "transitionOnBreak" },
  );
});

void test("anything else is a generic failure", () => {
  assert.deepEqual(kioskFailure({ status: 500 }), { kind: "other" });
  assert.deepEqual(kioskFailure({ status: 400, code: "VALIDATION_ERROR" }), {
    kind: "other",
  });
});
