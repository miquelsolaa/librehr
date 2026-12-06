import {
  AUTH_STORAGE_KEY,
  OFFLINE_CLOCK_STATUS_KEY,
  STATUS_AFTER,
  createQueuedClockEvent,
  sameClockOwner,
  withClockQueueStore,
} from "./storage.js";

const { document, localStorage, location } = globalThis;
const actions = [...document.querySelectorAll("button[data-event]")];
const statuses = [...document.querySelectorAll("[data-status]")];
const unavailable = document.querySelector("#unavailable");
const pending = document.querySelector("#pending");
const error = document.querySelector("#error");
const openApp = document.querySelector("#open-app");
const signIn = document.querySelector("#sign-in");
let writing = false;
let reconnect = false;
let checkingConnection = false;
let renderId = 0;
let expiryTimer;

function readSnapshot() {
  try {
    const active = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY));
    const saved = JSON.parse(localStorage.getItem(OFFLINE_CLOCK_STATUS_KEY));
    if (Number.isFinite(saved?.expiresAt) && saved.expiresAt <= Date.now()) {
      localStorage.removeItem(OFFLINE_CLOCK_STATUS_KEY);
      return null;
    }
    if (
      typeof active?.role === "string" &&
      active.role !== "auditor" &&
      sameClockOwner(active, saved) &&
      typeof saved.userId === "string" &&
      typeof saved.organizationId === "string" &&
      Number.isFinite(saved.expiresAt) &&
      saved.expiresAt > Date.now() &&
      statuses.some((label) => label.dataset.status === saved.status)
    ) {
      return saved;
    }
  } catch {
    // Storage can be disabled or cleared.
  }
  return null;
}

function readQueue(rows, owner) {
  return rows
    .filter(
      (row) =>
        sameClockOwner(row, owner) &&
        typeof row.id === "string" &&
        Object.hasOwn(STATUS_AFTER, row.eventType) &&
        typeof row.occurredAt === "string" &&
        Number.isFinite(Date.parse(row.occurredAt)),
    )
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}

function effectiveStatus(saved, queue) {
  const last = queue.at(-1);
  return last ? STATUS_AFTER[last.eventType] : saved?.status;
}

async function render() {
  const id = ++renderId;
  let saved = readSnapshot();
  let queue = [];
  if (saved) {
    try {
      queue = readQueue(
        await withClockQueueStore("readonly", (store) => store.getAll()),
        saved,
      );
    } catch {
      saved = null;
    }
  }
  if (id !== renderId) return;
  // The account can change while IndexedDB is reading the queue.
  const current = readSnapshot();
  if (
    !sameClockOwner(saved, current) ||
    saved?.expiresAt !== current?.expiresAt
  ) {
    saved = null;
    queue = [];
  }
  const status = effectiveStatus(saved, queue);
  actions.forEach((action) => {
    action.hidden = action.dataset.when !== status;
    action.disabled = writing;
  });
  statuses.forEach((label) => {
    label.hidden = label.dataset.status !== status;
  });
  unavailable.hidden = Boolean(saved);
  pending.hidden = queue.length === 0;
  signIn.hidden = Boolean(saved);
  globalThis.clearTimeout(expiryTimer);
  if (saved)
    expiryTimer = globalThis.setTimeout(
      render,
      Math.max(0, saved.expiresAt - Date.now()),
    );
}

async function openOnlineClock() {
  if (checkingConnection || !globalThis.navigator.onLine) return;
  if (writing) {
    reconnect = true;
    return;
  }
  checkingConnection = true;
  try {
    const response = await globalThis.fetch("/api/healthz", {
      credentials: "omit",
      cache: "no-store",
    });
    if (response.ok && globalThis.navigator.onLine) {
      // A user could have tapped while the connection check was in flight.
      if (writing) reconnect = true;
      else location.replace(openApp.href);
    }
  } catch {
    // Stay on the clock when the connection is still unusable.
  } finally {
    checkingConnection = false;
  }
}

async function saveAction(action) {
  if (writing) return;
  const owner = readSnapshot();
  if (!owner) {
    await render();
    return;
  }
  writing = true;
  actions.forEach((button) => {
    button.disabled = true;
  });
  error.hidden = true;
  const occurredAt = new Date().toISOString();
  let saved = false;
  try {
    await withClockQueueStore("readwrite", (store) => {
      const request = store.getAll();
      request.onsuccess = () => {
        const current = readSnapshot();
        if (
          sameClockOwner(owner, current) &&
          action.dataset.when ===
            effectiveStatus(current, readQueue(request.result, owner))
        ) {
          store.put(
            createQueuedClockEvent(owner, action.dataset.event, occurredAt),
          );
          saved = true;
        }
      };
      return request;
    });
  } catch {
    saved = false;
  } finally {
    writing = false;
    error.hidden = saved;
    await render();
    if (reconnect) {
      reconnect = false;
      void openOnlineClock();
    }
  }
}

// The public template can be fetched on its own. Only a fallback launch may
// display account state or clock controls.
if (!location.pathname.startsWith("/offline-clock/")) {
  actions.forEach((action) =>
    action.addEventListener("click", () => void saveAction(action)),
  );
  globalThis.addEventListener("storage", (event) => {
    if (
      event.key === null ||
      event.key === AUTH_STORAGE_KEY ||
      event.key === OFFLINE_CLOCK_STATUS_KEY
    ) {
      // Clear any owner-scoped details before the asynchronous queue read.
      [...actions, ...statuses, pending, error].forEach((element) => {
        element.hidden = true;
      });
      void render();
    }
  });
  globalThis.addEventListener("pageshow", () => void render());
  globalThis.addEventListener("focus", () => void render());
  globalThis.addEventListener("online", () => void openOnlineClock());
  void render();
}
