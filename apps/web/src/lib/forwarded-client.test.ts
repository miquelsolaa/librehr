import assert from "node:assert/strict";
import { test } from "node:test";
import { forwardedClientAddress, webTrustProxy } from "./forwarded-client";

test("takes the address the trusted proxy appended, never a spoofed one", () => {
  assert.equal(forwardedClientAddress("203.0.113.7", 1), "203.0.113.7");
  assert.equal(
    forwardedClientAddress("6.6.6.6, 203.0.113.7", 1),
    "203.0.113.7",
  );
  assert.equal(
    forwardedClientAddress("6.6.6.6, 203.0.113.7, 10.0.0.2", 2),
    "203.0.113.7",
  );
  assert.equal(forwardedClientAddress(" 2001:db8::1 ", 1), "2001:db8::1");
});

test("forwards nothing without a trusted proxy or a usable address", () => {
  assert.equal(forwardedClientAddress("203.0.113.7", 0), null);
  assert.equal(forwardedClientAddress(null, 1), null);
  assert.equal(forwardedClientAddress("", 1), null);
  // Shorter than the trusted chain: misconfigured, so nothing is trusted.
  assert.equal(forwardedClientAddress("203.0.113.7", 2), null);
  assert.equal(forwardedClientAddress("not-an-ip", 1), null);
  assert.equal(forwardedClientAddress("203.0.113.7\r\nX-Evil: 1", 1), null);
});

test("reads TRUST_PROXY, treating anything invalid as 0", () => {
  assert.equal(webTrustProxy("1"), 1);
  assert.equal(webTrustProxy(undefined), 0);
  assert.equal(webTrustProxy("-1"), 0);
  assert.equal(webTrustProxy("lots"), 0);
});
