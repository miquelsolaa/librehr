// Row and chain-link shapes of `time_events` (TIM-002), kept apart from
// the repository so the write path stays readable.

export interface TimeEventRow {
  id: string;
  organizationId: string;
  employeeId: string;
  eventType: string; // clock_in, clock_out, break_start, break_end, correction
  occurredAt: Date;
  recordedAt: Date;
  source: string;
  actorId: string;
  refEventId: string | null;
  reason: string | null;
  prevHash: string | null;
  hash: string;
  /** 1 = legacy unkeyed hash (unverifiable), 2 = keyed chain. */
  hashVersion: number;
  /** Position in the employee's v2 chain; null for legacy rows. */
  seq: number | null;
  createdAt: Date;
}

export type TimeEventKind =
  "clock_in" | "clock_out" | "break_start" | "break_end" | "correction";

/** Origin of a time event. Always chosen by the server route, never by the client. */
export type TimeEventOrigin = "web" | "mobile" | "kiosk" | "manual" | "import";

/**
 * Exactly the values stored for a v2 event, as the chain signer must hash
 * them. Timestamps are ISO 8601 UTC strings with milliseconds.
 */
export interface TimeChainLink {
  id: string;
  organizationId: string;
  employeeId: string;
  seq: number;
  eventType: TimeEventKind;
  occurredAt: string;
  recordedAt: string;
  source: TimeEventOrigin;
  actorId: string;
  refEventId: string | null;
  reason: string | null;
  prevHash: string | null;
}

/** Computes the v2 chain hash of a link (the HMAC key lives outside this package). */
export type TimeChainSigner = (link: TimeChainLink) => string;

export const TIME_CHAIN_HASH_VERSION = 2;
