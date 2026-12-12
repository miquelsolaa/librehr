import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { apiClient } from "./api-client";
import {
  IDENTITY_FRESH_MS,
  cacheOfflineClockStatus,
  clearOfflineClockStatus,
  forgetRefusedOfflineClockStatus,
} from "./offline-clock-status";
import { OFFLINE_CLOCK_STATUS_KEY } from "../../public/offline-clock/storage.js";

const owner = {
  userId: "10000000-0000-4000-8000-000000000001",
  organizationId: "20000000-0000-4000-8000-000000000001",
};
const other = {
  userId: "10000000-0000-4000-8000-000000000002",
  organizationId: owner.organizationId,
};

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  },
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { serviceWorker: { register: () => Promise.resolve() } },
});

/** The account the fake API says is signed in, and how often it was asked. */
let signedIn: { id: string; organizationId: string; role: string };
let identityChecks = 0;

beforeEach(() => {
  store.clear();
  clearOfflineClockStatus();
  mock.timers.reset();
  identityChecks = 0;
  signedIn = {
    id: owner.userId,
    organizationId: owner.organizationId,
    role: "employee",
  };
  mock.method(apiClient, "getMe", async () => {
    identityChecks++;
    return { user: signedIn };
  });
});

const snapshot = () => {
  const raw = store.get(OFFLINE_CLOCK_STATUS_KEY);
  return raw ? (JSON.parse(raw) as { userId: string; status: string }) : null;
};

test("the first snapshot is written only after the server confirms the account", async () => {
  await cacheOfflineClockStatus(owner, "clocked_in", () => owner);
  assert.equal(identityChecks, 1);
  assert.equal(snapshot()?.userId, owner.userId);
  assert.equal(snapshot()?.status, "clocked_in");
});

test("a snapshot is refused when the server reports another account or an auditor", async () => {
  signedIn = { ...signedIn, id: other.userId };
  await cacheOfflineClockStatus(owner, "clocked_in", () => owner);
  assert.equal(snapshot(), null);

  signedIn = {
    id: owner.userId,
    organizationId: owner.organizationId,
    role: "auditor",
  };
  await cacheOfflineClockStatus(owner, "clocked_in", () => owner);
  assert.equal(snapshot(), null);
  // A refusal is never remembered as a confirmation.
  assert.equal(identityChecks, 2);
});

test("status refreshes in quick succession reuse one identity check", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  await cacheOfflineClockStatus(owner, "clocked_out", () => owner);
  mock.timers.tick(IDENTITY_FRESH_MS - 1);
  await cacheOfflineClockStatus(owner, "clocked_in", () => owner);
  assert.equal(identityChecks, 1);
  // The newer status is still stored.
  assert.equal(snapshot()?.status, "clocked_in");

  mock.timers.tick(1);
  await cacheOfflineClockStatus(owner, "on_break", () => owner);
  assert.equal(identityChecks, 2);
});

test("a confirmation is not reused for another account", async () => {
  await cacheOfflineClockStatus(owner, "clocked_in", () => owner);
  signedIn = { ...signedIn, id: other.userId };
  await cacheOfflineClockStatus(other, "clocked_in", () => other);
  assert.equal(identityChecks, 2);
  assert.equal(snapshot()?.userId, other.userId);
});

test("sign-out or a refused request forgets the confirmation", async () => {
  await cacheOfflineClockStatus(owner, "clocked_in", () => owner);
  clearOfflineClockStatus();
  await cacheOfflineClockStatus(owner, "clocked_in", () => owner);
  assert.equal(identityChecks, 2);

  forgetRefusedOfflineClockStatus({ status: 401 });
  assert.equal(snapshot(), null);
  await cacheOfflineClockStatus(owner, "clocked_in", () => owner);
  assert.equal(identityChecks, 3);
});

test("an identity answer that arrives after the account changed writes nothing", async () => {
  let active: typeof owner | null = owner;
  mock.method(apiClient, "getMe", async () => {
    identityChecks++;
    active = null;
    return { user: signedIn };
  });
  await cacheOfflineClockStatus(owner, "clocked_in", () => active);
  assert.equal(snapshot(), null);
  // Nor does it count as a confirmation for the next refresh.
  active = owner;
  await cacheOfflineClockStatus(owner, "clocked_in", () => active);
  assert.equal(identityChecks, 2);
});
