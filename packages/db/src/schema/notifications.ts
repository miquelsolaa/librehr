import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  uuid,
  boolean,
  integer,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { primaryId, organizationIdCol, timestamps } from "./common.js";
import { organizations } from "./platform.js";
import { users } from "./identity.js";

export const notifications = pgTable(
  "notifications",
  {
    id: primaryId(),
    organizationId: organizationIdCol().references(() => organizations.id, {
      onDelete: "cascade",
    }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    category: text("category").notNull(), // leave_request, leave_decision, time_record, system
    link: text("link"),
    read: boolean("read").default(false).notNull(),
    ...timestamps,
  },
  (table) => [
    index("notifications_org_user_idx").on(table.organizationId, table.userId),
    index("notifications_read_idx").on(table.userId, table.read),
    // NOT-002: a user's notifications, newest first (migration 0075).
    index("notifications_user_created_idx").on(table.userId, table.createdAt),
    // TIM-003: one missing clock-out reminder per user and day (migration 0032).
    uniqueIndex("notifications_missing_clock_out_once")
      .on(table.organizationId, table.userId, table.category, table.link)
      .where(sql`${table.category} = 'time_missing_clock_out'`),
  ],
);

/** Transactional email outbox; delivered payloads are removed by the worker. */
export const noticeEmailOutbox = pgTable(
  "notice_email_outbox",
  {
    id: primaryId(),
    organizationId: organizationIdCol().references(() => organizations.id, {
      onDelete: "cascade",
    }),
    recipient: text("recipient").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    attempts: integer("attempts").default(0).notNull(),
  },
  (table) => [
    index("notice_email_outbox_due_idx").on(
      table.nextAttemptAt,
      table.createdAt,
      table.id,
    ),
  ],
);
