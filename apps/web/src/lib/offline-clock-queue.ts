import { z } from "zod";
import {
  ClockActionActorSchema,
  type ClockActionActor,
} from "@librehr/contracts";
import { withClockQueueStore } from "../../public/offline-clock/storage.js";

/**
 * Clock actions taken while offline, kept in IndexedDB until the API has
 * them (TIM-001). Each entry holds only what the punch itself sends to the
 * API plus the ids of whose punch it is, so it is never replayed under a
 * different account. No names, emails or notes are stored.
 */

const QueuedClockEventSchema = ClockActionActorSchema.extend({
  id: z.string().min(1),
  eventType: z.enum(["clock_in", "clock_out", "break_start", "break_end"]),
  /** Device instant of the tap; the API uses it as the idempotency key. */
  occurredAt: z.string().datetime(),
});
export type QueuedClockEvent = z.infer<typeof QueuedClockEventSchema>;

export type QueueOwner = ClockActionActor;

/** Stores a clock action. Rejects when the device cannot keep it. */
export async function enqueueClockEvent(
  event: QueuedClockEvent,
): Promise<void> {
  await withClockQueueStore("readwrite", (store) =>
    store.put(QueuedClockEventSchema.parse(event)),
  );
}

/** The owner's queued actions, oldest tap first. Unreadable entries are skipped. */
export async function listQueuedClockEvents(
  owner: QueueOwner,
): Promise<QueuedClockEvent[]> {
  const rows = await withClockQueueStore<unknown[]>("readonly", (store) =>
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
  await withClockQueueStore("readwrite", (store) => store.delete(id));
}

/**
 * A punch the API refused for good, kept so the person can see it and act
 * (TIM-001/TIM-003: never dropped silently). It is stored under `refused`,
 * without the top-level owner ids, so nothing treats it as waiting to send.
 */
const RefusedClockEventSchema = z.object({
  id: z.string().min(1),
  refused: QueuedClockEventSchema.omit({ id: true }),
});

/** Moves a queued action out of the send queue; it stays on the device. */
export async function markClockEventRefused(
  event: QueuedClockEvent,
): Promise<void> {
  const { id, ...refused } = QueuedClockEventSchema.parse(event);
  await withClockQueueStore("readwrite", (store) =>
    store.put(RefusedClockEventSchema.parse({ id, refused })),
  );
}

/** The owner's refused actions, oldest tap first. */
export async function listRefusedClockEvents(
  owner: QueueOwner,
): Promise<QueuedClockEvent[]> {
  const rows = await withClockQueueStore<unknown[]>("readonly", (store) =>
    store.getAll(),
  );
  return rows
    .flatMap((row) => {
      const parsed = RefusedClockEventSchema.safeParse(row);
      return parsed.success
        ? [{ id: parsed.data.id, ...parsed.data.refused }]
        : [];
    })
    .filter(
      (e) =>
        e.userId === owner.userId && e.organizationId === owner.organizationId,
    )
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}
