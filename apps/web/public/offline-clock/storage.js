export const AUTH_STORAGE_KEY = "librehr_auth_session";
export const OFFLINE_CLOCK_STATUS_KEY = "librehr_offline_clock_status";

const DB_NAME = "librehr-offline";
const STORE = "clock-queue";

export const STATUS_AFTER = {
  clock_in: "clocked_in",
  break_end: "clocked_in",
  break_start: "on_break",
  clock_out: "clocked_out",
};

export function sameClockOwner(left, right) {
  return Boolean(
    left &&
    right &&
    left.userId === right.userId &&
    left.organizationId === right.organizationId,
  );
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function withClockQueueStore(mode, run) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function createQueuedClockEvent(owner, eventType, occurredAt) {
  return {
    id: `${owner.userId}:${owner.organizationId}:${occurredAt}:${eventType}`,
    userId: owner.userId,
    organizationId: owner.organizationId,
    eventType,
    occurredAt,
  };
}
