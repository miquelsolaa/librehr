import {
  pgTable,
  text,
  uuid,
  jsonb,
  timestamp,
  index,
} from "drizzle-orm/pg-core";
import { primaryId, organizationIdCol } from "./common.js";
import { organizations } from "./platform.js";

export const auditLog = pgTable(
  "audit_log",
  {
    id: primaryId(),
    organizationId: organizationIdCol().references(() => organizations.id, {
      onDelete: "cascade",
    }),
    actorId: uuid("actor_id"),
    action: text("action").notNull(), // e.g. auth.login, employee.read_sensitive, time.correct
    entityType: text("entity_type"), // e.g. user, employee, leave_request
    entityId: uuid("entity_id"),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    details: jsonb("details"),
    metadata: jsonb("metadata"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    // Unused: nothing writes these two columns and nothing verifies them. The
    // audit log is append-only (trigger and privileges), not a hash chain;
    // only time_events is chained (TIM-002).
    prevHash: text("prev_hash"),
    hash: text("hash"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("audit_log_org_idx").on(table.organizationId),
    index("audit_log_created_idx").on(table.createdAt),
    index("audit_log_entity_idx").on(table.entityType, table.entityId),
    // ADM-002 (migration 0075): the list's keyset order and resource filter.
    index("audit_log_org_created_id_idx").on(
      table.organizationId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index("audit_log_org_resource_idx").on(
      table.organizationId,
      table.resourceType,
      table.resourceId,
    ),
  ],
);
