import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TWO_FACTOR_ENROLMENT_EVENT,
  reportEnrolmentRequired,
} from "./two-factor-enrolment";

// AUTH-003: only the API's enrolment refusal is reported to the shell.
const events = new EventTarget();
let seen = 0;
events.addEventListener(TWO_FACTOR_ENROLMENT_EVENT, () => seen++);
Object.assign(globalThis, { window: events });

/** Lets the body read inside reportEnrolmentRequired settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const problem = (status: number, code: string) =>
  new Response(JSON.stringify({ title: "x", status, code }), { status });

test("reports a TWO_FACTOR_ENROLMENT_REQUIRED refusal and leaves the body readable", async () => {
  seen = 0;
  const response = problem(403, "TWO_FACTOR_ENROLMENT_REQUIRED");
  reportEnrolmentRequired(response);
  await settle();
  assert.equal(seen, 1);
  assert.deepEqual(await response.json(), {
    title: "x",
    status: 403,
    code: "TWO_FACTOR_ENROLMENT_REQUIRED",
  });
});

test("ignores other refusals, other statuses and bodies that are not JSON", async () => {
  seen = 0;
  reportEnrolmentRequired(problem(403, "FORBIDDEN"));
  reportEnrolmentRequired(problem(401, "TWO_FACTOR_ENROLMENT_REQUIRED"));
  reportEnrolmentRequired(new Response("<html>", { status: 403 }));
  await settle();
  assert.equal(seen, 0);
});
