import type {
  ClockActionActor,
  ClockRequest,
  ClockStatusResponse,
} from "@librehr/contracts";

type ClockEventType = ClockRequest["eventType"];

export const AUTH_STORAGE_KEY: string;
export const OFFLINE_CLOCK_STATUS_KEY: string;
export const STATUS_AFTER: Record<
  ClockEventType,
  ClockStatusResponse["status"]
>;

export function sameClockOwner(
  left: ClockActionActor | null,
  right: ClockActionActor | null,
): boolean;

export function withClockQueueStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T>;

export function createQueuedClockEvent(
  owner: ClockActionActor,
  eventType: ClockEventType,
  occurredAt: string,
): ClockActionActor & {
  id: string;
  eventType: ClockEventType;
  occurredAt: string;
};
