import {
  buildWebhookRequest,
  isWebhookSuccess,
  WEBHOOK_REQUEST_TIMEOUT_MS,
  type WebhookDeliveryEvent,
} from "@librehr/core";
import {
  OutboundUrlNotAllowedError,
  resolveOutboundTarget,
  type OutboundUrlPolicy,
} from "@librehr/db/outbound/url";
import {
  OutboundTimeoutError,
  type OutboundSender,
} from "@librehr/db/outbound/request";

/** One claimed delivery, with the webhook's current URL and secret. */
export interface WebhookSendInput {
  deliveryId: string;
  organizationId: string;
  event: WebhookDeliveryEvent;
  occurredAt: Date;
  data: object;
  url: string;
  secret: string;
}

/**
 * Why a try failed, for logs and tests. Never the URL, the response body or
 * the payload: the URL can carry a receiver token in its query string.
 */
export type WebhookFailureReason =
  "http_status" | "redirect" | "unreachable" | "timeout" | "target_not_allowed";

export type WebhookSendOutcome =
  | { ok: true; statusCode: number }
  | { ok: false; statusCode: number; reason: WebhookFailureReason };

/**
 * Sends one signed delivery. The SSRF guard runs right before the request
 * (the stored URL's DNS answer may have changed since it was saved) and the
 * socket is pinned to the addresses it checked; redirects are never followed.
 * Called with no transaction open: a slow receiver holds no row lock.
 */
export async function sendWebhookDelivery(
  input: WebhookSendInput,
  deps: { send: OutboundSender; urlPolicy: OutboundUrlPolicy },
  timestamp: number = Math.floor(Date.now() / 1000),
): Promise<WebhookSendOutcome> {
  let target;
  try {
    target = await resolveOutboundTarget(input.url, deps.urlPolicy);
  } catch (err) {
    if (err instanceof OutboundUrlNotAllowedError) {
      return { ok: false, statusCode: 0, reason: "target_not_allowed" };
    }
    throw err;
  }
  const { body, headers } = buildWebhookRequest({
    deliveryId: input.deliveryId,
    event: input.event,
    organizationId: input.organizationId,
    occurredAt: input.occurredAt.toISOString(),
    data: input.data,
    secret: input.secret,
    timestamp,
  });
  try {
    const { status } = await deps.send(target, {
      method: "POST",
      headers,
      body,
      timeoutMs: WEBHOOK_REQUEST_TIMEOUT_MS,
    });
    if (isWebhookSuccess(status)) return { ok: true, statusCode: status };
    const reason = status >= 300 && status < 400 ? "redirect" : "http_status";
    return { ok: false, statusCode: status, reason };
  } catch (err) {
    const reason =
      err instanceof OutboundTimeoutError ? "timeout" : "unreachable";
    return { ok: false, statusCode: 0, reason };
  }
}
