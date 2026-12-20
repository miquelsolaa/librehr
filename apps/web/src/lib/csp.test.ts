import assert from "node:assert/strict";
import { test } from "node:test";
import { buildContentSecurityPolicy } from "./csp";

/** The sources of one directive, e.g. `connect-src`. */
function directive(policy: string, name: string): string[] {
  const found = policy
    .split("; ")
    .find((part) => part === name || part.startsWith(`${name} `));
  assert.ok(found, `missing ${name}`);
  return found.split(" ").slice(1);
}

const production = (apiBaseUrl: string) =>
  buildContentSecurityPolicy({ nonce: "abc123", production: true, apiBaseUrl });

test("production does not allow connections to arbitrary local ports", () => {
  const policy = production("");
  assert.deepEqual(directive(policy, "connect-src"), ["'self'"]);
  assert.ok(!policy.includes("localhost"));
  assert.ok(!policy.includes("127.0.0.1"));
});

test("production allows exactly the configured API origin", () => {
  assert.deepEqual(
    directive(production("https://api.example.invalid/base/"), "connect-src"),
    ["'self'", "https://api.example.invalid"],
  );
  // The default of a local production build: one port, not every port.
  assert.deepEqual(
    directive(production("http://localhost:3001"), "connect-src"),
    ["'self'", "http://localhost:3001"],
  );
});

test("development keeps local ports for the dev servers", () => {
  const policy = buildContentSecurityPolicy({
    nonce: "abc123",
    production: false,
    apiBaseUrl: "http://localhost:3001",
  });
  assert.deepEqual(directive(policy, "connect-src"), [
    "'self'",
    "http://localhost:3001",
    "http://localhost:*",
    "http://127.0.0.1:*",
  ]);
  assert.ok(directive(policy, "script-src").includes("'unsafe-eval'"));
});

test("scripts need the nonce: no unsafe-inline and no eval in production", () => {
  const scripts = directive(production(""), "script-src");
  assert.deepEqual(scripts, ["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
});

test("the service worker and framing rules are stated explicitly", () => {
  const policy = production("");
  assert.deepEqual(directive(policy, "worker-src"), ["'self'"]);
  assert.deepEqual(directive(policy, "frame-ancestors"), ["'none'"]);
  assert.deepEqual(directive(policy, "object-src"), ["'none'"]);
  assert.deepEqual(directive(policy, "default-src"), ["'self'"]);
  assert.deepEqual(directive(policy, "base-uri"), ["'self'"]);
  assert.deepEqual(directive(policy, "form-action"), ["'self'"]);
});
