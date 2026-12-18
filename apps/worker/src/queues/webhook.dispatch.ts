import { z } from "zod";
import {
  WEBHOOK_DELIVERY_EVENTS,
  WEBHOOK_MAX_ATTEMPTS,
  webhookRetryDelaySeconds,
} from "@librehr/core";
import { WebhookRepository, withTenant, type Sql } from "@librehr/db";
import type { OutboundUrlPolicy } from "@librehr/db/outbound/url";
import type { OutboundSender } from "@librehr/db/outbound/request";
import { parsePayload } from "../lib/payload.js";
import {
  sendWebhookDelivery,
  type WebhookSendInput,
  type WebhookSendOutcome,
} from "../lib/webhook-send.js";

export const WebhookDispatchPayloadSchema = z.strictObject({});
export const webhookDispatchSingletonKey = (): string => "webhook.dispatch";

/** Validate queue input before starting the outbox sweep. */
export async function handleWebhookDispatch(
  job: { data: unknown },
  dispatch: () => Promise<void>,
): Promise<void> {
  parsePayload("webhook.dispatch", WebhookDispatchPayloadSchema, job.data);
  await dispatch();
}

/**
 * How long a claimed delivery is hidden from other sweeps. Well above the
 * request timeout, so a delivery is only claimed again when the process that
 * claimed it died before recording the result.
 */
const CLAIM_LEASE_SECONDS = 120;
const SWEEP_LIMIT = 100;
const PARALLEL_SENDS = 5;

export interface WebhookDispatchDeps {
  sql: Sql;
  send: OutboundSender;
  urlPolicy: OutboundUrlPolicy;
  /** Finished deliveries are purged this many days after completion. */
  retentionDays: number;
  logger: { warn(obj: object): void; error(obj: object): void };
}

const RowSchema = z.object({
  id: z.guid(),
  webhook_id: z.guid(),
  event: z.enum(WEBHOOK_DELIVERY_EVENTS as [string, ...string[]]),
  payload: z.record(z.string(), z.unknown()),
  attempts: z.number().int(),
  created_at: z.date(),
});

interface Claim {
  input: Omit<WebhookSendInput, "secret">;
  /** Null when the sealed signing secret could not be opened. */
  secret: string | null;
  webhookId: string;
  attempt: number;
}

const webhookRepo = new WebhookRepository();

/**
 * Claims one due delivery in its organization's RLS context: row lock with
 * SKIP LOCKED, then a lease on next_attempt_at, committed before any request
 * is made. A delivery whose webhook was disabled, or no longer subscribes to
 * the event, is cancelled instead (deleted webhooks cascade their rows).
 */
async function claim(
  sql: Sql,
  organizationId: string,
  deliveryId: string,
): Promise<Claim | null> {
  return withTenant(sql, { organizationId }, async (tx) => {
    const rows = await tx`
      SELECT id, webhook_id, event, payload, attempts, created_at
      FROM webhook_delivery_outbox
      WHERE id = ${deliveryId} AND status = 'pending' AND next_attempt_at <= now()
      FOR UPDATE SKIP LOCKED`;
    if (!rows[0]) return null;
    const row = RowSchema.parse(rows[0]);
    const webhook = await webhookRepo.getForDelivery(tx, row.webhook_id);
    if (!webhook?.enabled || !webhook.events.includes(row.event)) {
      await tx`UPDATE webhook_delivery_outbox
        SET status = 'cancelled', completed_at = now() WHERE id = ${row.id}`;
      return null;
    }
    let secret: string | null;
    try {
      secret = webhook.openSecret();
    } catch {
      // No ENVELOPE_MASTER_KEY for the worker, or a removed previous key:
      // the try fails without sending and is retried like any failure.
      secret = null;
    }
    await tx`UPDATE webhook_delivery_outbox SET attempts = attempts + 1,
        next_attempt_at = now() + make_interval(secs => ${CLAIM_LEASE_SECONDS})
      WHERE id = ${row.id}`;
    return {
      webhookId: row.webhook_id,
      attempt: row.attempts + 1,
      input: {
        deliveryId: row.id,
        organizationId,
        event: row.event as WebhookSendInput["event"],
        occurredAt: row.created_at,
        data: row.payload,
        url: webhook.url,
      },
      secret,
    };
  });
}

/**
 * Records a try. Guarded by the attempt number, so a result that arrives
 * after another sweep re-claimed the row (lease expired) changes nothing.
 * The webhook's "last delivery" shows every real try, as the test ping does.
 */
async function record(
  sql: Sql,
  claimed: Claim,
  outcome: WebhookSendOutcome,
): Promise<"delivered" | "retry" | "failed"> {
  const { deliveryId, organizationId } = claimed.input;
  const result = outcome.ok
    ? "delivered"
    : claimed.attempt >= WEBHOOK_MAX_ATTEMPTS
      ? "failed"
      : "retry";
  await withTenant(sql, { organizationId }, async (tx) => {
    const updated =
      result === "retry"
        ? await tx`UPDATE webhook_delivery_outbox
            SET last_status_code = ${outcome.statusCode},
              next_attempt_at = now() + make_interval(secs => ${webhookRetryDelaySeconds(claimed.attempt)})
            WHERE id = ${deliveryId} AND status = 'pending' AND attempts = ${claimed.attempt}`
        : await tx`UPDATE webhook_delivery_outbox
            SET status = ${result}, completed_at = now(),
              last_status_code = ${outcome.statusCode}
            WHERE id = ${deliveryId} AND status = 'pending' AND attempts = ${claimed.attempt}`;
    if (updated.count > 0) {
      await webhookRepo.updateDeliveryStatus(
        tx,
        claimed.webhookId,
        outcome.statusCode,
      );
    }
  });
  return result;
}

async function deliverOne(
  deps: WebhookDispatchDeps,
  item: { delivery_id: string; organization_id: string },
): Promise<void> {
  const claimed = await claim(deps.sql, item.organization_id, item.delivery_id);
  if (!claimed) return;
  const outcome: WebhookSendOutcome =
    claimed.secret === null
      ? { ok: false, statusCode: 0, reason: "secret_unreadable" }
      : await sendWebhookDelivery(
          { ...claimed.input, secret: claimed.secret },
          deps,
        );
  const result = await record(deps.sql, claimed, outcome);
  if (!outcome.ok) {
    // Ids, the event name and numbers only: never the URL or the payload.
    deps.logger.warn({
      msg:
        result === "failed"
          ? "webhook delivery failed permanently"
          : "webhook delivery failed; will retry",
      requirement: "ADM-006",
      deliveryId: claimed.input.deliveryId,
      webhookId: claimed.webhookId,
      organizationId: claimed.input.organizationId,
      event: claimed.input.event,
      attempt: claimed.attempt,
      maxAttempts: WEBHOOK_MAX_ATTEMPTS,
      statusCode: outcome.statusCode,
      reason: outcome.reason,
    });
  }
}

/**
 * One outbox sweep: send due deliveries (a few at a time, each claimed,
 * committed, sent and recorded on its own), then purge finished rows older
 * than the retention period. A failing row is logged and left for the next
 * sweep; it never stops the others.
 */
export async function dispatchWebhookDeliveries(
  deps: WebhookDispatchDeps,
): Promise<void> {
  const due = await deps.sql<
    { delivery_id: string; organization_id: string }[]
  >`
    SELECT * FROM public.librehr_due_webhook_deliveries(${SWEEP_LIMIT})`;
  for (let i = 0; i < due.length; i += PARALLEL_SENDS) {
    await Promise.all(
      due.slice(i, i + PARALLEL_SENDS).map((item) =>
        deliverOne(deps, item).catch((err: unknown) => {
          deps.logger.error({
            msg: "webhook delivery could not be processed",
            requirement: "ADM-006",
            deliveryId: item.delivery_id,
            organizationId: item.organization_id,
            err: err instanceof Error ? err.name : "unknown",
          });
        }),
      ),
    );
  }
  await deps.sql`SELECT public.librehr_purge_webhook_deliveries(
    now() - make_interval(days => ${deps.retentionDays}))`;
}
