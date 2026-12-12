import type { LibreHrApiClient } from "@librehr/contracts";
import {
  listQueuedClockEvents,
  markClockEventRefused,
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

export type ClockFailure =
  /** Nothing answered, or a gateway answered for an API it cannot reach. */
  | "unreachable"
  /** The API answered, and may accept the same punch later. */
  | "retryable"
  /** The API will never accept this punch as sent. */
  | "permanent";

/**
 * Sorts a failed clock request (TIM-001). Validation and state conflicts
 * (400, 409, 422) are final: resending the same punch gets the same answer.
 * Everything else can change without touching the punch: the session
 * (401, 403), a missing employee profile (404), rate limits (429) and server
 * errors (5xx). An unknown status counts as retryable, so a punch is only
 * ever set aside on an explicit refusal.
 */
export function classifyClockFailure(err: unknown): ClockFailure {
  if (isUnreachable(err)) return "unreachable";
  const status = problemOf(err)?.status;
  return status === 400 || status === 409 || status === 422
    ? "permanent"
    : "retryable";
}

export type ReplayOutcome =
  /** Every queued action was sent, or set aside as refused for good. */
  | "done"
  /** The API is still out of reach; try again later. */
  | "unreachable"
  /** The API refused an action for now; it stays queued and needs attention. */
  | "refused";

/** Where queued punches live; replaced by an in-memory store in tests. */
export interface ClockQueueStore {
  list(owner: QueueOwner): Promise<QueuedClockEvent[]>;
  remove(id: string): Promise<void>;
  markRefused(event: QueuedClockEvent): Promise<void>;
}

const deviceStore: ClockQueueStore = {
  list: listQueuedClockEvents,
  remove: removeQueuedClockEvent,
  markRefused: markClockEventRefused,
};

export type ClockClient = Pick<
  LibreHrApiClient,
  "clock" | "createTimeCorrection"
>;

/**
 * Sends one queued punch. Within the server's clock tolerance it is recorded
 * as a punch at the device instant; older ones become a correction request
 * for approval, as the API requires for backdated time (TIM-003), carrying
 * the device instant as the proposed time.
 */
async function send(
  client: ClockClient,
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
 * accepted. A punch refused for good is set aside as "not recorded" (kept on
 * the device for the person to act on) and the later ones still go out, so
 * one bad punch cannot block clocking. Any other failure stops the replay
 * with the punch still queued, so the record keeps its order. Calls made
 * while a replay runs share it.
 */
export function replayQueuedClockEvents(
  client: ClockClient,
  owner: QueueOwner,
  correctionReason: string,
  store: ClockQueueStore = deviceStore,
): Promise<ReplayOutcome> {
  const key = `${owner.userId}:${owner.organizationId}`;
  const running = inFlight.get(key);
  if (running) return running;
  const replay = (async (): Promise<ReplayOutcome> => {
    try {
      for (const event of await store.list(owner)) {
        try {
          await send(client, event, correctionReason);
        } catch (err) {
          const failure = classifyClockFailure(err);
          if (failure === "unreachable") return "unreachable";
          if (failure === "retryable") return "refused";
          await store.markRefused(event);
          continue;
        }
        await store.remove(event.id);
      }
      return "done";
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, replay);
  return replay;
}
