import {
  pgTable,
  text,
  uuid,
  index,
  integer,
  jsonb,
  timestamp,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { primaryId, organizationIdCol } from "./common.js";
import { organizations, webhooks } from "./platform.js";

/**
 * Webhook delivery outbox (ADM-006, migration 0079). Rows are queued in the
 * event's transaction and sent by the worker; finished rows are purged after
 * WEBHOOK_DELIVERY_RETENTION_DAYS.
 */
export const webhookDeliveryOutbox = pgTable(
  "webhook_delivery_outbox",
  {
    id: primaryId(),
    organizationId: organizationIdCol().references(() => organizations.id, {
      onDelete: "cascade",
    }),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastStatusCode: integer("last_status_code"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    index("webhook_delivery_outbox_due_idx")
      .on(table.nextAttemptAt, table.createdAt, table.id)
      .where(sql`${table.status} = 'pending'`),
    index("webhook_delivery_outbox_webhook_idx").on(table.webhookId),
    index("webhook_delivery_outbox_completed_idx")
      .on(table.completedAt)
      .where(sql`${table.status} <> 'pending'`),
  ],
);
