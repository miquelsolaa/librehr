import { z } from "zod";
import { WEBHOOK_MAX_ATTEMPTS } from "@librehr/core";
import type { Sql } from "@librehr/db";
import type { OutboundUrlPolicy } from "@librehr/db/outbound/url";
import type { OutboundSender } from "@librehr/db/outbound/request";
import { parsePayload } from "../lib/payload.js";
import { sendWebhookDelivery } from "../lib/webhook-send.js";
import {
  claimDelivery,
  recordDelivery,
  spendFailedClaim,
} from "../lib/webhook-claim.js";
import {
  selectDueDeliveries,
  type DueDelivery,
  type WebhookSelectLimits,
} from "../lib/webhook-select.js";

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

export interface WebhookSweepLimits extends WebhookSelectLimits {
  /** Requests in flight at once. */
  parallel: number;
  /** Tries one webhook gets in one sweep, across rounds. */
  perWebhookPerSweep: number;
  /**
   * No new round or batch starts after this long. The sweep runs every
   * minute, so this stays below 60 s minus the request timeout.
   */
  budgetMs: number;
}

export const DEFAULT_SWEEP_LIMITS: WebhookSweepLimits = {
  probe: 500,
  perOrganization: 25,
  perWebhook: 10,
  perWebhookPerSweep: 20,
  parallel: 5,
  budgetMs: 50_000,
};

export interface WebhookDispatchDeps {
  sql: Sql;
  send: OutboundSender;
  urlPolicy: OutboundUrlPolicy;
  /** Finished deliveries are purged this many days after completion. */
  retentionDays: number;
  logger: { warn(obj: object): void; error(obj: object): void };
  /** Tests shrink these; production uses {@link DEFAULT_SWEEP_LIMITS}. */
  limits?: Partial<WebhookSweepLimits>;
  now?: () => number;
}

type Outcome =
  | "sent"
  | "spent"
  | "cancelled"
  | "poison"
  | "secret_unreadable"
  | "skipped"
  | "error";

interface SweepState {
  /** Deliveries started per webhook so far in this sweep. */
  tries: Map<string, number>;
  /** Webhooks whose secret could not be opened, for one warning per sweep. */
  unreadable: Map<string, number>;
}

async function deliverOne(
  deps: WebhookDispatchDeps,
  item: DueDelivery,
  state: SweepState,
): Promise<Outcome> {
  let result;
  try {
    result = await claimDelivery(
      deps.sql,
      item.organizationId,
      item.deliveryId,
    );
  } catch (err) {
    // Unexpected for one row: spend a try so it cannot block the queue.
    const spent = await spendFailedClaim(
      deps.sql,
      item.organizationId,
      item.deliveryId,
    ).catch(() => false);
    deps.logger.error({
      msg: "webhook delivery could not be processed",
      requirement: "ADM-006",
      deliveryId: item.deliveryId,
      organizationId: item.organizationId,
      attemptSpent: spent,
      err: err instanceof Error ? err.name : "unknown",
    });
    return spent ? "spent" : "error";
  }
  if (result.kind === "poison") {
    deps.logger.error({
      msg: "webhook delivery row is malformed; marked failed",
      requirement: "ADM-006",
      deliveryId: item.deliveryId,
      organizationId: item.organizationId,
    });
  }
  if (result.kind === "secret_unreadable") {
    state.unreadable.set(
      result.webhookId,
      (state.unreadable.get(result.webhookId) ?? 0) + 1,
    );
  }
  if (result.kind !== "claimed") return result.kind;
  const claimed = result.claim;
  const outcome = await sendWebhookDelivery(claimed.input, deps);
  const recorded = await recordDelivery(deps.sql, claimed, outcome);
  if (!outcome.ok) {
    // Ids, the event name and numbers only: never the URL or the payload.
    deps.logger.warn({
      msg:
        recorded === "failed"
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
  return "sent";
}

/**
 * One outbox sweep. Rounds of fairly picked due deliveries (see
 * selectDueDeliveries) are sent a few at a time, each claimed, committed,
 * sent and recorded on its own, until nothing is due, a round changes
 * nothing, or the time budget runs out. Finished rows older than the
 * retention period are then purged. A failing row is logged and never stops
 * the others.
 */
export async function dispatchWebhookDeliveries(
  deps: WebhookDispatchDeps,
): Promise<void> {
  const limits = { ...DEFAULT_SWEEP_LIMITS, ...deps.limits };
  const now = deps.now ?? Date.now;
  const started = now();
  const outOfTime = () => now() - started >= limits.budgetMs;
  const state: SweepState = { tries: new Map(), unreadable: new Map() };
  let first = true;
  for (;;) {
    const full = new Set(
      [...state.tries]
        .filter(([, n]) => n >= limits.perWebhookPerSweep)
        .map(([id]) => id),
    );
    const due = await selectDueDeliveries(deps.sql, limits, full);
    if (due.length === 0) break;
    let progress = false;
    for (let i = 0; i < due.length; i += limits.parallel) {
      if (!first && outOfTime()) break;
      first = false;
      const batch = due.slice(i, i + limits.parallel).filter((item) => {
        // Rows of a webhook that reached its share wait for the next sweep.
        const tries = state.tries.get(item.webhookId) ?? 0;
        if (tries >= limits.perWebhookPerSweep) return false;
        state.tries.set(item.webhookId, tries + 1);
        return true;
      });
      const outcomes = await Promise.all(
        batch.map((item) => deliverOne(deps, item, state)),
      );
      if (outcomes.some((o) => o !== "skipped" && o !== "error")) {
        progress = true;
      }
    }
    if (!progress || outOfTime()) break;
  }
  if (state.unreadable.size > 0) {
    deps.logger.warn({
      msg: "webhook signing secrets could not be opened: deliveries postponed without using a try; check that the worker has the same WEBHOOK_SECRET_KEY as the API",
      requirement: "ADM-006",
      webhookIds: [...state.unreadable.keys()],
      deliveries: [...state.unreadable.values()].reduce((a, b) => a + b, 0),
    });
  }
  await deps.sql`SELECT public.librehr_purge_webhook_deliveries(
    now() - make_interval(days => ${deps.retentionDays}))`;
}
