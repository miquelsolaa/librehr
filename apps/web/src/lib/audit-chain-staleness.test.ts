import assert from "node:assert/strict";
import { test } from "node:test";
import { isAuditChainCheckStale } from "@/lib/audit-chain-staleness";

// ADM-002: a daily check that stopped running must not keep showing an old
// "verified" as if it were current.
const now = Date.parse("2026-01-17T12:00:00.000Z");

void test("a result from the last two days is current", () => {
  assert.equal(isAuditChainCheckStale("2026-01-17T03:00:00.000Z", now), false);
  assert.equal(isAuditChainCheckStale("2026-01-15T12:00:00.000Z", now), false);
});

void test("a result older than 48 hours is stale", () => {
  assert.equal(isAuditChainCheckStale("2026-01-15T11:59:59.000Z", now), true);
  assert.equal(isAuditChainCheckStale("2025-12-01T03:00:00.000Z", now), true);
});

void test("an unreadable instant is stale", () => {
  assert.equal(isAuditChainCheckStale("not a date", now), true);
});
