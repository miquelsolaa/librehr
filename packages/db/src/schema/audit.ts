import {
  pgTable,
  text,
  uuid,
  jsonb,
  timestamp,
  index,
  bigint,
  boolean,
  primaryKey,
  unique,
  uniqueIndex,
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
    // Database-managed chain; all writers are covered by the insert trigger.
    // NULL only inside the inserting transaction: linked at commit (0080).
    chainSeq: bigint("chain_seq", { mode: "number" }),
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
    uniqueIndex("audit_log_org_chain_seq_idx").on(
      table.organizationId,
      table.chainSeq,
    ),
  ],
);

/** Hash links retained when the associated audit payload is purged. */
export const auditChainLinks = pgTable(
  "audit_chain_links",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    auditId: uuid("audit_id").notNull(),
    prevHash: text("prev_hash"),
    hash: text("hash").notNull(),
    purged: boolean("purged").default(false).notNull(),
  },
  (table) => [
    primaryKey({
      name: "audit_chain_links_pkey",
      columns: [table.organizationId, table.seq],
    }),
    unique("audit_chain_links_organization_id_audit_id_key").on(
      table.organizationId,
      table.auditId,
    ),
  ],
);
