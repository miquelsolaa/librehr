import { randomBytes, randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { sealWebhookSecret } from "../src/crypto/webhook-secret-key.js";

// Test-only helpers. The webhook repository reads only sealed signing
// secrets, so fixtures that insert webhook rows directly seal them here, the
// same way the API does (bound to the row and organization, under
// WEBHOOK_SECRET_KEY or the development key).

/**
 * A signing secret sealed for one webhook row.
 *
 * @example
 * const id = randomUUID();
 * const secret = sealedWebhookSecret(orgId, id, "whsec_fixture");
 */
export function sealedWebhookSecret(
  organizationId: string,
  webhookId: string,
  plaintext = `whsec_${randomBytes(12).toString("hex")}`,
): string {
  return sealWebhookSecret(plaintext, {
    table: "webhooks",
    column: "secret",
    organizationId,
    rowId: webhookId,
  });
}

export interface WebhookFixture {
  organizationId: string;
  id?: string;
  name?: string;
  url?: string;
  /** Omitted: no events. */
  events?: string[];
  enabled?: boolean;
  /** Plaintext secret to seal; random when omitted. */
  secret?: string;
}

/**
 * Inserts a webhook with a sealed secret through a pool that may set
 * `organization_id` (superuser or owner, not the RLS-bound app pool).
 * Returns the id and the plaintext secret.
 *
 * @example
 * const { id } = await insertWebhookFixture(db.sql, {
 *   organizationId: orgId,
 *   events: ["employee.created"],
 * });
 */
export async function insertWebhookFixture(
  sql: Sql,
  fixture: WebhookFixture,
): Promise<{ id: string; secret: string }> {
  const id = fixture.id ?? randomUUID();
  const secret = fixture.secret ?? `whsec_${randomBytes(12).toString("hex")}`;
  const sealed = sealedWebhookSecret(fixture.organizationId, id, secret);
  await sql`
    INSERT INTO webhooks (id, organization_id, name, url, secret, events, enabled)
    VALUES (${id}, ${fixture.organizationId}, ${fixture.name ?? "Receiver"},
      ${fixture.url ?? "https://hooks.example.com/in"}, ${sealed},
      ${sql.json(fixture.events ?? [])}, ${fixture.enabled ?? true})`;
  return { id, secret };
}
