import { withTenant, type Sql } from "@librehr/db";

/** A due delivery picked for this round of a sweep. */
export interface DueDelivery {
  deliveryId: string;
  organizationId: string;
  webhookId: string;
}

export interface WebhookSelectLimits {
  /** Rows the cross-organization listing returns (the function caps at 500). */
  probe: number;
  /** Rows taken from one organization per round. */
  perOrganization: number;
  /** Rows taken for one webhook per round. */
  perWebhook: number;
}

/**
 * Picks the due deliveries for one round, fairly: organizations take turns
 * (round-robin) and no webhook gets more than `perWebhook` rows, so a dead
 * endpoint with a long backlog, or one busy organization, cannot keep the
 * others waiting.
 *
 * The cross-organization listing (migration 0079) is oldest-first, so it only
 * shows which organizations have work when it is not full. When it is full,
 * every organization is asked: a backlog in one must not hide the rest.
 * Each organization is read in its own RLS context. `exclude` drops webhooks
 * that already had their share of this sweep.
 */
export async function selectDueDeliveries(
  sql: Sql,
  limits: WebhookSelectLimits,
  exclude: ReadonlySet<string>,
): Promise<DueDelivery[]> {
  const probe = await sql<{ organization_id: string }[]>`
    SELECT organization_id
    FROM public.librehr_due_webhook_deliveries(${limits.probe})`;
  if (probe.length === 0) return [];
  let organizations = [...new Set(probe.map((r) => r.organization_id))];
  if (probe.length >= limits.probe) {
    const all = await sql<{ organization_id: string }[]>`
      SELECT organization_id FROM public.librehr_scheduler_organizations()`;
    organizations = [
      ...new Set([...organizations, ...all.map((r) => r.organization_id)]),
    ];
  }
  const excluded = [...exclude];
  const perOrganization: DueDelivery[][] = [];
  for (const organizationId of organizations) {
    const rows = await withTenant(
      sql,
      { organizationId },
      (tx) =>
        tx<{ id: string; webhook_id: string }[]>`
        SELECT id, webhook_id FROM (
          SELECT id, webhook_id, next_attempt_at, created_at,
            row_number() OVER (PARTITION BY webhook_id
              ORDER BY next_attempt_at, created_at, id) AS n
          FROM webhook_delivery_outbox
          WHERE status = 'pending' AND next_attempt_at <= now()
            AND NOT (webhook_id = ANY(${excluded}::uuid[]))
        ) due
        WHERE n <= ${limits.perWebhook}
        ORDER BY n, next_attempt_at, created_at, id
        LIMIT ${limits.perOrganization}`,
    );
    if (rows.length > 0) {
      perOrganization.push(
        rows.map((r) => ({
          deliveryId: r.id,
          organizationId,
          webhookId: r.webhook_id,
        })),
      );
    }
  }
  return roundRobin(perOrganization);
}

/**
 * Interleaves lists: the first of each, then the second of each, and so on.
 *
 * @example
 * roundRobin([[1, 2, 3], [4]]); // [1, 4, 2, 3]
 */
export function roundRobin<T>(lists: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) {
    for (const list of lists) {
      const item = list[i];
      if (item !== undefined) out.push(item);
    }
  }
  return out;
}
