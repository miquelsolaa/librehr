import assert from "node:assert/strict";
import { test } from "node:test";
import { landingPath, safeReturnPath, signInPath } from "./return-path";

const ORIGIN = "https://hr.example";

test("keeps a same-origin path with its query and drops the fragment", () => {
  assert.equal(
    safeReturnPath("/ca/time-off?view=list#top", ORIGIN),
    "/ca/time-off?view=list",
  );
});

test("refuses anything that could leave the origin", () => {
  for (const raw of [
    "//evil.example/x",
    "/\\evil.example/x",
    "\\\\evil.example",
    "https://evil.example/x",
    "javascript:alert(1)",
    "/%0a/evil",
    "/\tevil",
    "ca/home",
    "",
    null,
    undefined,
  ]) {
    const result = safeReturnPath(raw, ORIGIN);
    assert.ok(
      result === null || new URL(result, ORIGIN).origin === ORIGIN,
      `unsafe: ${String(raw)}`,
    );
  }
  assert.equal(safeReturnPath("//evil.example/x", ORIGIN), null);
  assert.equal(safeReturnPath("/\\evil.example/x", ORIGIN), null);
  assert.equal(safeReturnPath("https://evil.example/x", ORIGIN), null);
  assert.equal(safeReturnPath("/\tevil", ORIGIN), null);
});

test("never returns to an auth page", () => {
  assert.equal(safeReturnPath("/en/sign-in?returnTo=/en/home", ORIGIN), null);
  assert.equal(safeReturnPath("/ca/verify-email", ORIGIN), null);
  assert.equal(safeReturnPath("/es/invite/abc", ORIGIN), null);
});

test("refuses very long values", () => {
  assert.equal(safeReturnPath(`/${"a".repeat(3000)}`, ORIGIN), null);
});

test("builds the sign-in path with an encoded return path", () => {
  assert.equal(signInPath("ca", null), "/ca/sign-in");
  assert.equal(
    signInPath("en", "/en/time-off?view=list"),
    "/en/sign-in?returnTo=%2Fen%2Ftime-off%3Fview%3Dlist",
  );
});

test("sends a kiosk device to the kiosk screen and everyone else home", () => {
  assert.equal(landingPath("ca", "kiosk"), "/ca/kiosk");
  for (const role of ["employee", "manager", "admin", "auditor"]) {
    assert.equal(landingPath("es", role), "/es/home");
  }
});
