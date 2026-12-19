import assert from "node:assert/strict";
import { test } from "node:test";
import { clockActionLabel, clockTransitionMessage } from "@/lib/clock-labels";

// TIM-001 / TIM-010: a punch refused as invalid for the current status is
// explained by what the person should do instead.

void test("explains an invalid transition by the current status", () => {
  const refused = (currentStatus?: string) => ({
    status: 409,
    code: "INVALID_CLOCK_TRANSITION",
    ...(currentStatus ? { currentStatus } : {}),
  });
  assert.equal(
    clockTransitionMessage(refused("on_break")),
    "transitionOnBreak",
  );
  assert.equal(
    clockTransitionMessage(refused("clocked_in")),
    "transitionClockedIn",
  );
  assert.equal(
    clockTransitionMessage(refused("clocked_out")),
    "transitionClockedOut",
  );
  assert.equal(clockTransitionMessage(refused()), "actionFailed");
});

void test("ignores every other failure", () => {
  assert.equal(clockTransitionMessage({ status: 409, code: "CONFLICT" }), null);
  assert.equal(
    clockTransitionMessage({ status: 401, code: "INVALID_CLOCK_TRANSITION" }),
    null,
  );
  assert.equal(clockTransitionMessage(new Error("offline")), null);
  assert.equal(clockTransitionMessage(undefined), null);
});

void test("labels known clock actions only", () => {
  assert.equal(clockActionLabel("break_end"), "endBreak");
  assert.equal(clockActionLabel("correction"), null);
});
