import { z } from "zod";
import {
  WEBHOOK_DELIVERY_EVENTS,
  WEBHOOK_MAX_ATTEMPTS,
  webhookRetryDelaySeconds,
} from "@librehr/core";
import { WebhookRepository, withTenant, type Sql } from "@librehr/db";
import type { WebhookSendInput, WebhookSendOutcome } from "./webhook-send.js";

/**
 * How long a claimed delivery is hidden from other sweeps. Well above the
 * request timeout, so a delivery is only claimed again when the process that
 * claimed it died before recording the result.
 */
export const CLAIM_LEASE_SECONDS = 120;

/**
 * How long a delivery whose signing secret cannot be opened waits before it
 * is looked at again. No attempt is used: the receiver never saw a request.
 */
export const SECRET_RETRY_SECONDS = 300;

const RowSchema = z.object({
  id: z.guid(),
  webhook_id: z.guid(),
  event: z.enum(WEBHOOK_DELIVERY_EVENTS as [string, ...string[]]),
  payload: z.record(z.string(), z.unknown()),
  attempts: z.number().int().min(0),
  created_at: z.date(),
});

export interface Claim {
  input: WebhookSendInput;
  webhookId: string;
  attempt: number;
}

/** What claiming one listed delivery did. */
export type ClaimResult =
  | { kind: "claimed"; claim: Claim }
  /** Locked by another sweep, or no longer due: nothing changed. */
  | { kind: "skipped" }
  /** Its webhook was disabled or no longer subscribes to the event. */
  | { kind: "cancelled" }
  /** The stored row does not match the delivery contract: marked failed. */
  | { kind: "poison" }
  /** Postponed by {@link SECRET_RETRY_SECONDS}, attempts unchanged. */
  | { kind: "secret_unreadable"; webhookId: string };

const webhookRepo = new WebhookRepository();

/**
 * Claims one due delivery in its organization's RLS context: row lock with
 * SKIP LOCKED, then a lease (attempts + 1, next_attempt_at), committed before
 * any request is made. Nothing in here throws for a bad row: a row that does
 * not parse is marked failed in the same transaction, so it cannot come back
 * at the head of every sweep.
 */
export async function claimDelivery(
  sql: Sql,
  organizationId: string,
  deliveryId: string,
): Promise<ClaimResult> {
  return withTenant(sql, { organizationId }, async (tx) => {
    const rows = await tx`
      SELECT id, webhook_id, event, payload, attempts, created_at
      FROM webhook_delivery_outbox
      WHERE id = ${deliveryId} AND status = 'pending' AND next_attempt_at <= now()
      FOR UPDATE SKIP LOCKED`;
    if (!rows[0]) return { kind: "skipped" };
    const parsed = RowSchema.safeParse(rows[0]);
    if (!parsed.success) {
      await tx`UPDATE webhook_delivery_outbox
        SET status = 'failed', completed_at = now() WHERE id = ${deliveryId}`;
      return { kind: "poison" };
    }
    const row = parsed.data;
    const webhook = await webhookRepo.getForDelivery(tx, row.webhook_id);
    if (!webhook?.enabled || !webhook.events.includes(row.event)) {
      await tx`UPDATE webhook_delivery_outbox
        SET status = 'cancelled', completed_at = now() WHERE id = ${row.id}`;
      return { kind: "cancelled" };
    }
    let secret: string;
    try {
      secret = webhook.openSecret();
    } catch {
      // A missing or changed WEBHOOK_SECRET_KEY is an operator problem, not a
      // receiver one: postpone without spending one of the tries.
      await tx`UPDATE webhook_delivery_outbox
        SET next_attempt_at = now() + make_interval(secs => ${SECRET_RETRY_SECONDS})
        WHERE id = ${row.id}`;
      return { kind: "secret_unreadable", webhookId: row.webhook_id };
    }
    await tx`UPDATE webhook_delivery_outbox SET attempts = attempts + 1,
        next_attempt_at = now() + make_interval(secs => ${CLAIM_LEASE_SECONDS})
      WHERE id = ${row.id}`;
    return {
      kind: "claimed",
      claim: {
        webhookId: row.webhook_id,
        attempt: row.attempts + 1,
        input: {
          deliveryId: row.id,
          organizationId,
          event: row.event as WebhookSendInput["event"],
          occurredAt: row.created_at,
          data: row.payload,
          url: webhook.url,
          secret,
        },
      },
    };
  });
}

/**
 * Used when claiming a row threw (say, its webhook row is unreadable): spends
 * one try in a statement of its own and backs off, or fails the row on the
 * last try, so a row that always throws cannot stay at the head of the queue.
 * Returns false when the row was not changed (locked, or no longer pending).
 */
export async function spendFailedClaim(
  sql: Sql,
  organizationId: string,
  deliveryId: string,
): Promise<boolean> {
  return withTenant(sql, { organizationId }, async (tx) => {
    const [row] = await tx<{ attempts: number }[]>`
      SELECT attempts FROM webhook_delivery_outbox
      WHERE id = ${deliveryId} AND status = 'pending'
      FOR UPDATE SKIP LOCKED`;
    if (!row) return false;
    const attempt = row.attempts + 1;
    if (attempt >= WEBHOOK_MAX_ATTEMPTS) {
      await tx`UPDATE webhook_delivery_outbox SET attempts = ${attempt},
        status = 'failed', completed_at = now() WHERE id = ${deliveryId}`;
    } else {
      await tx`UPDATE webhook_delivery_outbox SET attempts = ${attempt},
        next_attempt_at = now() + make_interval(secs => ${webhookRetryDelaySeconds(attempt)})
        WHERE id = ${deliveryId}`;
    }
    return true;
  });
}

/**
 * Records a try. Guarded by the attempt number, so a result that arrives
 * after another sweep re-claimed the row (lease expired) changes nothing.
 * The webhook's "last delivery" shows every real try, as the test ping does.
 *
 * The webhook row is locked before the delivery row: deleting a webhook locks
 * it and then cascades to its deliveries, and the opposite order here could
 * deadlock with that delete.
 */
export async function recordDelivery(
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
    const hook = await tx`SELECT id FROM webhooks
      WHERE id = ${claimed.webhookId} FOR NO KEY UPDATE`;
    // Deleted meanwhile: its deliveries are gone with it.
    if (hook.length === 0) return;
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
