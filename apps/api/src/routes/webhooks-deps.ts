// Shared wiring for the webhook route files.
import type { MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import { parseWebhookEvents } from "@librehr/contracts";
import type {
  AuditRepository,
  WebhookListRow,
  WebhookRepository,
} from "@librehr/db";
import type { OutboundUrlPolicy } from "../lib/outbound-url.js";
import type { OutboundSender } from "../lib/outbound-request.js";

export interface WebhookRouteDeps {
  sql: Sql;
  urlPolicy: OutboundUrlPolicy;
  send: OutboundSender;
  testLimit: MiddlewareHandler;
  webhookRepo: WebhookRepository;
  auditRepo: AuditRepository;
}

/**
 * Response shape: the signing secret is included only when it was just
 * generated (create or rotation), never on reads.
 */
export function toWebhookResponse(row: WebhookListRow, secret?: string) {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    url: row.url,
    ...(secret ? { secret } : {}),
    events: parseWebhookEvents(row.events),
    enabled: row.enabled,
    lastDeliveryStatus: row.lastDeliveryStatus,
    lastDeliveredAt: row.lastDeliveredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
