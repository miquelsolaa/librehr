import { randomUUID } from "node:crypto";
import type { TenantTx } from "../with-tenant.js";
import {
  storedEnvelopeVersion,
  type EncryptedColumnRef,
} from "../crypto/encrypted-columns.js";
import {
  openWebhookSecret,
  sealWebhookSecret,
} from "../crypto/webhook-secret-key.js";
import { jsonStringArray } from "./json-array.js";

/**
 * The HMAC signing secret is envelope-sealed (SEC-5, D-7), bound to its row
 * and organization, under the dedicated WEBHOOK_SECRET_KEY: the delivery
 * worker opens it without holding the instance envelope key.
 */
function secretRef(
  organizationId: string,
  rowId: string,
): Extract<EncryptedColumnRef, { table: "webhooks" }> {
  return { table: "webhooks", column: "secret", organizationId, rowId };
}

function revealSecret(row: {
  id: string;
  organizationId: string;
  secret: string;
}): string {
  // A value that is not an envelope is read as is: test fixtures insert
  // plaintext secrets directly. Everything the API writes is sealed.
  return storedEnvelopeVersion(row.secret) === null
    ? row.secret
    : openWebhookSecret(row.secret, secretRef(row.organizationId, row.id));
}

export interface WebhookRow {
  id: string;
  organizationId: string;
  name: string;
  url: string;
  secret: string;
  events: string[];
  enabled: boolean;
  lastDeliveryStatus: number | null;
  lastDeliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A webhook as the delivery worker reads it (see `getForDelivery`). */
export interface WebhookDeliveryTarget {
  url: string;
  events: string[];
  enabled: boolean;
  openSecret: () => string;
}

/** A webhook as listed: the signing secret is never read for listings. */
export type WebhookListRow = Omit<WebhookRow, "secret">;

const parseEvents = jsonStringArray;

export class WebhookRepository {
  async list(tx: TenantTx): Promise<WebhookListRow[]> {
    const rows = await tx<WebhookListRow[]>`
      SELECT
        id,
        organization_id as "organizationId",
        name,
        url,
        events,
        enabled,
        last_delivery_status as "lastDeliveryStatus",
        last_delivered_at as "lastDeliveredAt",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM webhooks
      ORDER BY created_at DESC
    `;
    return rows.map((r) => ({
      ...r,
      events: parseEvents(r.events),
    }));
  }

  async getById(tx: TenantTx, id: string): Promise<WebhookRow | null> {
    const rows = await tx<WebhookRow[]>`
      SELECT
        id,
        organization_id as "organizationId",
        name,
        url,
        secret,
        events,
        enabled,
        last_delivery_status as "lastDeliveryStatus",
        last_delivered_at as "lastDeliveredAt",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM webhooks
      WHERE id = ${id}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      ...row,
      secret: revealSecret(row),
      events: parseEvents(row.events),
    };
  }

  /**
   * What the delivery worker needs. The secret is opened only when asked
   * for, so a disabled or unsubscribed webhook is skipped without needing
   * WEBHOOK_SECRET_KEY, and a failure to open it is the caller's to handle.
   */
  async getForDelivery(
    tx: TenantTx,
    id: string,
  ): Promise<WebhookDeliveryTarget | null> {
    const rows = await tx<
      Pick<
        WebhookRow,
        "id" | "organizationId" | "url" | "secret" | "events" | "enabled"
      >[]
    >`
      SELECT id, organization_id as "organizationId", url, secret, events, enabled
      FROM webhooks WHERE id = ${id}`;
    const row = rows[0];
    if (!row) return null;
    return {
      url: row.url,
      events: parseEvents(row.events),
      enabled: row.enabled,
      openSecret: () => revealSecret(row),
    };
  }

  async create(
    tx: TenantTx,
    data: {
      name: string;
      url: string;
      secret: string;
      events: string[];
      enabled?: boolean;
    },
  ): Promise<WebhookRow> {
    const enabled = data.enabled ?? true;
    // The id is chosen here because the envelope is bound to it.
    const id = randomUUID();
    const organizationId = tx.__tenantContext.organizationId;
    const rows = await tx<WebhookRow[]>`
      INSERT INTO webhooks (
        id,
        name,
        url,
        secret,
        events,
        enabled
      ) VALUES (
        ${id},
        ${data.name},
        ${data.url},
        ${sealWebhookSecret(data.secret, secretRef(organizationId, id))},
        ${tx.json(data.events)},
        ${enabled}
      )
      RETURNING
        id,
        organization_id as "organizationId",
        name,
        url,
        secret,
        events,
        enabled,
        last_delivery_status as "lastDeliveryStatus",
        last_delivered_at as "lastDeliveredAt",
        created_at as "createdAt",
        updated_at as "updatedAt"
    `;
    const row = rows[0]!;
    return {
      ...row,
      secret: data.secret,
      events: parseEvents(row.events),
    };
  }

  /**
   * A webhook without its signing secret: what the update and delete routes
   * need, so neither depends on WEBHOOK_SECRET_KEY opening the secret (a lost
   * key must not stop an admin rotating the secret or deleting the webhook).
   */
  async getMetaById(tx: TenantTx, id: string): Promise<WebhookListRow | null> {
    const rows = await tx<WebhookListRow[]>`
      SELECT id, organization_id as "organizationId", name, url, events,
        enabled, last_delivery_status as "lastDeliveryStatus",
        last_delivered_at as "lastDeliveredAt", created_at as "createdAt",
        updated_at as "updatedAt"
      FROM webhooks WHERE id = ${id}`;
    const row = rows[0];
    return row ? { ...row, events: parseEvents(row.events) } : null;
  }

  /**
   * Updates a webhook. The stored secret is never opened: a new one is
   * sealed when given, otherwise the sealed value stays as it is (it is bound
   * to the row, which does not move). `secret` is returned only when set.
   */
  async update(
    tx: TenantTx,
    id: string,
    data: {
      name?: string;
      url?: string;
      secret?: string;
      events?: string[];
      enabled?: boolean;
    },
  ): Promise<(WebhookListRow & { secret: string | null }) | null> {
    const existing = await this.getMetaById(tx, id);
    if (!existing) return null;
    const sealed =
      data.secret === undefined
        ? null
        : sealWebhookSecret(
            data.secret,
            secretRef(existing.organizationId, id),
          );
    const rows = await tx<WebhookListRow[]>`
      UPDATE webhooks
      SET
        name = ${data.name ?? existing.name},
        url = ${data.url ?? existing.url},
        secret = coalesce(${sealed}::text, secret),
        events = ${tx.json(data.events ?? existing.events)},
        enabled = ${data.enabled ?? existing.enabled},
        updated_at = now()
      WHERE id = ${id}
      RETURNING
        id,
        organization_id as "organizationId",
        name,
        url,
        events,
        enabled,
        last_delivery_status as "lastDeliveryStatus",
        last_delivered_at as "lastDeliveredAt",
        created_at as "createdAt",
        updated_at as "updatedAt"
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      ...row,
      secret: data.secret ?? null,
      events: parseEvents(row.events),
    };
  }

  async delete(tx: TenantTx, id: string): Promise<boolean> {
    const result = await tx`
      DELETE FROM webhooks
      WHERE id = ${id}
    `;
    return (result.count ?? 0) > 0;
  }

  async updateDeliveryStatus(
    tx: TenantTx,
    id: string,
    status: number,
  ): Promise<void> {
    await tx`
      UPDATE webhooks
      SET
        last_delivery_status = ${status},
        last_delivered_at = now(),
        updated_at = now()
      WHERE id = ${id}
    `;
  }
}
