// Outbound webhook delivery rules (ADM-006): what each event carries, how a
// request is framed and signed, and when a failed delivery is tried again.
// The API queues events, the worker sends them; both import from here so
// the documented contract (docs/guides/webhooks.md) has one source.
import {
  signWebhookPayload,
  WEBHOOK_EVENTS,
  type WebhookEvent,
} from "./signer.js";

/** Events an organization can subscribe to (contracts mirrors this list). */
export type WebhookDeliveryEvent = Exclude<WebhookEvent, "test.ping">;
export const WEBHOOK_DELIVERY_EVENTS = WEBHOOK_EVENTS.filter(
  (event): event is WebhookDeliveryEvent => event !== "test.ping",
);

/**
 * The `data` object of each event. Identifiers and coarse, non-sensitive
 * facts only: no names, contact data, leave types or absence reasons, free
 * text (notes, decision or termination reasons), document titles, filenames
 * or categories. Receivers fetch anything else through the API with a token
 * whose scopes allow it.
 */
export interface WebhookEventDataMap {
  "employee.created": { employeeId: string };
  "employee.updated": { employeeId: string };
  /** `terminationDate` is the last day of employment (YYYY-MM-DD). */
  "employee.terminated": { employeeId: string; terminationDate: string };
  "leave.requested": { leaveRequestId: string; employeeId: string };
  "leave.approved": { leaveRequestId: string; employeeId: string };
  "leave.rejected": { leaveRequestId: string; employeeId: string };
  /** A pending request withdrawn, or an approved one cancelled. */
  "leave.cancelled": { leaveRequestId: string; employeeId: string };
  "time.clocked": {
    timeEventId: string;
    employeeId: string;
    eventType: string;
    /** ISO 8601 instant (UTC). */
    occurredAt: string;
    /** `web`, `kiosk` or `manual` (an approved correction). */
    source: string;
    /** Set when the event corrects an earlier one (approved correction). */
    correctsEventId: string | null;
  };
  "document.uploaded": {
    documentId: string;
    /** Null for company, department or location documents. */
    employeeId: string | null;
    /** Version number; 1 for a new document. */
    version: number;
  };
}

export type WebhookEventData<E extends WebhookDeliveryEvent> =
  WebhookEventDataMap[E];

/** Total tries, the first included, before a delivery is marked failed. */
export const WEBHOOK_MAX_ATTEMPTS = 8;
/** Per-request timeout; a slow receiver counts as a failed try. */
export const WEBHOOK_REQUEST_TIMEOUT_MS = 5000;
/** Retry delays double from this base... */
const RETRY_BASE_SECONDS = 60;
/** ...up to this cap. */
const RETRY_MAX_SECONDS = 4 * 60 * 60;

/**
 * Seconds to wait before the next try after `attemptsMade` failed tries
 * (1-based): 1, 2, 4, 8, 16, 32, 64 minutes, capped at 4 hours. With
 * {@link WEBHOOK_MAX_ATTEMPTS} = 8 the last try happens about 2 h 7 min
 * after the first.
 *
 * @example
 * webhookRetryDelaySeconds(1); // 60
 * webhookRetryDelaySeconds(3); // 240
 */
export function webhookRetryDelaySeconds(attemptsMade: number): number {
  const exponent = Math.max(0, Math.min(attemptsMade - 1, 20));
  return Math.min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** exponent);
}

/** True when a response status means the receiver accepted the delivery. */
export function isWebhookSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

export interface WebhookRequestInput {
  /** Unique per (event, webhook); the same on every retry. */
  deliveryId: string;
  event: WebhookDeliveryEvent | "test.ping";
  organizationId: string;
  /** When the event happened (ISO 8601); the same on every retry. */
  occurredAt: string;
  data: object;
  secret: string;
  /** Signing time, seconds since the epoch; new on every try. */
  timestamp: number;
}

/**
 * Builds the JSON body and headers of one delivery. The signature covers
 * `${timestamp}.${body}` (HMAC-SHA256, header `t=<timestamp>,v1=<hex>`), so
 * a receiver can reject replays older than its tolerance.
 *
 * @example
 * const { body, headers } = buildWebhookRequest({ deliveryId, event:
 *   "employee.created", organizationId, occurredAt, data: { employeeId },
 *   secret, timestamp: Math.floor(Date.now() / 1000) });
 */
export function buildWebhookRequest(input: WebhookRequestInput): {
  body: string;
  headers: Record<string, string>;
} {
  const body = JSON.stringify({
    id: input.deliveryId,
    event: input.event,
    timestamp: input.occurredAt,
    organizationId: input.organizationId,
    data: input.data,
  });
  const { header } = signWebhookPayload(body, input.secret, input.timestamp);
  return {
    body,
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "LibreHR-Webhook-Engine/1.0",
      "X-LibreHR-Signature-256": header,
      "X-LibreHR-Timestamp": String(input.timestamp),
      "X-LibreHR-Event": input.event,
      "X-LibreHR-Delivery": input.deliveryId,
    },
  };
}
