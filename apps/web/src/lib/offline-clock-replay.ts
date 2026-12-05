import type { LibreHrApiClient } from "@librehr/contracts";
import {
  listQueuedClockEvents,
  removeQueuedClockEvent,
  type QueueOwner,
  type QueuedClockEvent,
} from "@/lib/offline-clock-queue";

/**
 * The API client throws the parsed problem body (a plain object) when the
 * server answered, and fetch throws an Error when nothing came back.
 */
function problemOf(err: unknown): { status?: unknown; code?: unknown } | null {
  if (typeof err !== "object" || err === null || err instanceof Error) {
    return null;
  }
  return err as { status?: unknown; code?: unknown };
}

/**
 * True when the request may never have reached the API: no connection, or a
 * gateway answering for an API it cannot reach. Resending is safe because a
 * client-dated punch is idempotent on the server.
 */
export function isUnreachable(err: unknown): boolean {
  const problem = problemOf(err);
  if (!problem) return true;
  return (
    problem.status === 502 || problem.status === 503 || problem.status === 504
  );
}

export function isOutOfWindow(err: unknown): boolean {
  return problemOf(err)?.code === "TIME_EVENT_OUT_OF_WINDOW";
}

export type ReplayOutcome =
  /** Every queued action reached the API. */
  | "done"
  /** The API is still out of reach; try again later. */
  | "unreachable"
  /** The API refused an action; it stays queued and needs attention. */
  | "refused";

/**
 * Sends one queued punch. Within the server's clock tolerance it is recorded
 * as a punch at the device instant; older ones become a correction request
 * for approval, as the API requires for backdated time (TIM-003), carrying
 * the device instant as the proposed time.
 */
async function send(
  client: LibreHrApiClient,
  event: QueuedClockEvent,
  correctionReason: string,
): Promise<void> {
  const { userId, organizationId } = event;
  const expectedActor = { userId, organizationId };
  try {
    await client.clock({
      eventType: event.eventType,
      occurredAt: event.occurredAt,
      expectedActor,
    });
  } catch (err) {
    if (!isOutOfWindow(err)) throw err;
    await client.createTimeCorrection({
      proposedEventType: event.eventType,
      proposedOccurredAt: event.occurredAt,
      reason: correctionReason,
      expectedActor,
    });
  }
}

const inFlight = new Map<string, Promise<ReplayOutcome>>();

/**
 * Sends the owner's queued punches oldest first and removes each one the API
 * accepted. Stops at the first failure so the record keeps its order. Calls
 * made while a replay runs share it.
 */
export function replayQueuedClockEvents(
  client: LibreHrApiClient,
  owner: QueueOwner,
  correctionReason: string,
): Promise<ReplayOutcome> {
  const key = `${owner.userId}:${owner.organizationId}`;
  const running = inFlight.get(key);
  if (running) return running;
  const replay = (async (): Promise<ReplayOutcome> => {
    try {
      for (const event of await listQueuedClockEvents(owner)) {
        try {
          await send(client, event, correctionReason);
        } catch (err) {
          return isUnreachable(err) ? "unreachable" : "refused";
        }
        await removeQueuedClockEvent(event.id);
      }
      return "done";
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, replay);
  return replay;
}
