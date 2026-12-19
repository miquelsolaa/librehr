import { parseWebhookEvents } from "@librehr/contracts";
import type { WebhookDeliveryEvent, WebhookEventData } from "@librehr/core";
import type { TenantTx, TimeEventRow } from "@librehr/db";

/**
 * Queues one delivery per enabled webhook subscribed to `event`, in the
 * caller's transaction (ADM-006): a rolled-back change sends nothing, and a
 * committed one is delivered by the worker even if the API stops right after.
 * No HTTP call is made here. `data` must follow the documented event shape
 * (ids and coarse facts only, see WebhookEventDataMap).
 */
export async function queueWebhookEvent<E extends WebhookDeliveryEvent>(
  tx: TenantTx,
  event: E,
  data: WebhookEventData<E>,
): Promise<void> {
  const webhooks = await tx<{ id: string; events: unknown }[]>`
    SELECT id, events FROM webhooks WHERE enabled`;
  // Filtered here rather than in SQL: rows written by older code may hold a
  // JSON-encoded string, which parseWebhookEvents reads without failing.
  const ids = webhooks
    .filter((w) => parseWebhookEvents(w.events).includes(event))
    .map((w) => w.id);
  for (const webhookId of ids) {
    await tx`INSERT INTO webhook_delivery_outbox (webhook_id, event, payload)
      VALUES (${webhookId}, ${event}, ${tx.json(data)})`;
  }
}

/** Queues `time.clocked` for a newly appended time event. */
export function queueTimeClocked(
  tx: TenantTx,
  event: TimeEventRow,
): Promise<void> {
  return queueWebhookEvent(tx, "time.clocked", {
    timeEventId: event.id,
    employeeId: event.employeeId,
    eventType: event.eventType,
    occurredAt: event.occurredAt.toISOString(),
    source: event.source,
    correctsEventId: event.refEventId,
  });
}
