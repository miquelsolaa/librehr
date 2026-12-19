// TIM-006 export tables: split from time.ts to keep files small.
import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  uuid,
  timestamp,
  index,
  integer,
  date,
  bigint,
  uniqueIndex,
  unique,
  foreignKey,
  customType,
} from "drizzle-orm/pg-core";
import { primaryId, organizationIdCol } from "./common.js";
import { organizations } from "./platform.js";

// TIM-006 (#38): background organization exports (migration 0045). Outbox
// for the worker and record of what was issued; the stored file expires,
// the row is kept. RLS, CHECKs and the dispatch function live in the SQL.
export const timeExports = pgTable(
  "time_exports",
  {
    id: primaryId(), // also the exportId of the document and audit entry
    organizationId: organizationIdCol().references(() => organizations.id, {
      onDelete: "cascade",
    }),
    requestedBy: uuid("requested_by").notNull(), // users.id, no FK
    scope: text("scope").notNull().default("organization"),
    format: text("format").notNull(), // csv, pdf
    locale: text("locale").notNull(), // ca, es, en
    periodStart: date("period_start").notNull(),
    periodEnd: date("period_end").notNull(),
    employeeDays: integer("employee_days").notNull(),
    status: text("status").notNull().default("queued"), // queued, running, ready, failed, expired
    attempts: integer("attempts").notNull().default(0),
    contentHash: text("content_hash"),
    employeeCount: integer("employee_count"),
    byteSize: bigint("byte_size", { mode: "number" }),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    completedAt: timestamp("completed_at", {
      withTimezone: true,
      mode: "date",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    index("time_exports_requester_idx").on(
      table.organizationId,
      table.requestedBy,
      table.createdAt,
    ),
    uniqueIndex("time_exports_one_active_per_requester_idx")
      .on(table.organizationId, table.requestedBy)
      .where(sql`${table.status} IN ('queued', 'running')`),
    index("time_exports_active_idx")
      .on(table.createdAt, table.organizationId)
      .where(sql`${table.status} IN ('queued', 'running')`),
    index("time_exports_ready_expiry_idx")
      .on(table.organizationId, table.expiresAt)
      .where(sql`${table.status} = 'ready'`),
    unique("time_exports_id_org_key").on(table.id, table.organizationId),
  ],
);

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
});

// TIM-006 (#38, ADR 0009): bytes of a ready export, in the database under
// RLS. Inserted with the ready status and deleted with the expired one.
export const timeExportFiles = pgTable(
  "time_export_files",
  {
    exportId: uuid("export_id").primaryKey(),
    organizationId: organizationIdCol().references(() => organizations.id, {
      onDelete: "cascade",
    }),
    content: bytea("content").notNull(),
  },
  (table) => [
    foreignKey({
      name: "time_export_files_export_fk",
      columns: [table.exportId, table.organizationId],
      foreignColumns: [timeExports.id, timeExports.organizationId],
    }).onDelete("cascade"),
  ],
);
