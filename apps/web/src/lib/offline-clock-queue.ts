import { z } from "zod";
import {
  ClockActionActorSchema,
  type ClockActionActor,
} from "@librehr/contracts";

/**
 * Clock actions taken while offline, kept in IndexedDB until the API has
 * them (TIM-001). Each entry holds only what the punch itself sends to the
 * API plus the ids of whose punch it is, so it is never replayed under a
 * different account. No names, emails or notes are stored.
 */

const DB_NAME = "librehr-offline";
const STORE = "clock-queue";

const QueuedClockEventSchema = ClockActionActorSchema.extend({
  id: z.string().min(1),
  eventType: z.enum(["clock_in", "clock_out", "break_start", "break_end"]),
  /** Device instant of the tap; the API uses it as the idempotency key. */
  occurredAt: z.string().datetime(),
});
export type QueuedClockEvent = z.infer<typeof QueuedClockEventSchema>;

export type QueueOwner = ClockActionActor;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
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

/** Stores a clock action. Rejects when the device cannot keep it. */
export async function enqueueClockEvent(
  event: QueuedClockEvent,
): Promise<void> {
  await withStore("readwrite", (store) =>
    store.put(QueuedClockEventSchema.parse(event)),
  );
}

/** The owner's queued actions, oldest tap first. Unreadable entries are skipped. */
export async function listQueuedClockEvents(
  owner: QueueOwner,
): Promise<QueuedClockEvent[]> {
  const rows = await withStore<unknown[]>("readonly", (store) =>
    store.getAll(),
  );
  return rows
    .flatMap((row) => {
      const parsed = QueuedClockEventSchema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    })
    .filter(
      (e) =>
        e.userId === owner.userId && e.organizationId === owner.organizationId,
    )
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}

export async function removeQueuedClockEvent(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id));
}
