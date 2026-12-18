import { Hono, type Context } from "hono";
import type { Sql } from "postgres";
import {
  AuditChainVerificationSchema,
  createProblemDetails,
  encodeAuditCursor,
  ExportAuditLogQuerySchema,
  ListAuditLogQuerySchema,
} from "@librehr/contracts";
import { csvCell, csvDocument } from "@librehr/core";
import {
  withTenant,
  AUDIT_CHAIN_VERIFIED_ACTION,
  AuditRepository,
  type AuditLogPageRow,
  type TenantTx,
} from "@librehr/db";
import { parseQuery } from "../lib/validate.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import { requireAuth } from "../middleware/auth.js";
import { every } from "hono/combine";
import { createUserRateLimiter } from "../middleware/rate-limit.js";
import { can } from "../policies/can.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { logInspectorRead } from "../lib/inspector-access.js";
export interface AuditRouteOptions {
  rateLimitStore: RateLimitStore;
  trustProxy?: number | undefined;
  /** Per-user limit of the ADM-002 export; 10 per minute unless overridden. */
  exportRateLimit?: { windowMs: number; max: number } | undefined;
}

/** Rows read per query of the export; bounds memory and transaction length. */
const EXPORT_PAGE_SIZE = 500;
const EXPORT_COLUMNS = [
  "id",
  "created_at",
  "actor_id",
  "action",
  "resource_type",
  "resource_id",
  "metadata",
];

/** CSV lines of one page, every cell through the formula guard (csvCell). */
function csvRows(rows: readonly AuditLogPageRow[]): string {
  return rows
    .map(
      (row) =>
        `${[
          row.id,
          row.createdAt.toISOString(),
          row.actorId,
          row.action,
          row.resourceType,
          row.resourceId,
          row.metadata ? JSON.stringify(row.metadata) : null,
        ]
          .map((value) => csvCell(value))
          .join(",")}\r\n`,
    )
    .join("");
}

function forbiddenAuditProblem(c: Context) {
  const problem = createProblemDetails({
    status: 403,
    title: "Forbidden",
    detail: "You do not have permission to view the audit log",
    code: "FORBIDDEN",
  });
  return c.json(problem, 403, {
    "Content-Type": "application/problem+json",
  });
}

export function createAuditRoutes(sql: Sql, options: AuditRouteOptions) {
  const router = new Hono();
  const auditRepo = new AuditRepository();
  const exportAuth = every(
    requireAuth,
    createUserRateLimiter(
      "audit.export.user",
      options.rateLimitStore,
      options.exportRateLimit ?? { windowMs: 60_000, max: 10 },
      options.trustProxy,
    ),
  );

  router.get("/audit", requireAuth, async (c) => {
    const user = c.get("user");

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "audit.read",
    );

    if (!allowed) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to view the audit log",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const { cursor, ...filters } = parseQuery(c, ListAuditLogQuerySchema);

    const logs = await withUserTenant(sql, user, async (tx) => {
      const rows = await auditRepo.list(tx, { ...filters, before: cursor });
      // TIM-008: an inspector reading the audit trail is itself logged,
      // with the filter ids, dates and row count only.
      await logInspectorRead(auditRepo, tx, user, {
        action: "inspector.audit_log_access",
        resourceType: "audit_log",
        metadata: {
          resourceType: filters.resourceType ?? null,
          resourceId: filters.resourceId ?? null,
          actorId: filters.actorId ?? null,
          from: filters.from ?? null,
          to: filters.to ?? null,
          paged: cursor !== undefined,
          count: rows.length,
        },
      });
      return rows;
    });

    // Each row carries the cursor that continues after it, so a client pages
    // by sending back the last row's cursor until a page comes back short.
    return c.json(
      logs.map(({ createdAtExact, ...row }) => ({
        ...row,
        cursor: encodeAuditCursor({ createdAt: createdAtExact, id: row.id }),
      })),
    );
  });

  // ADM-002: the newest daily verification of the audit-log hash chain
  // (worker audit.verify-chain), so admins see a break without SQL access.
  router.get("/audit/chain-status", requireAuth, async (c) => {
    const user = c.get("user");
    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "audit.read",
    );
    if (!allowed) return forbiddenAuditProblem(c);

    const last = await withUserTenant(sql, user, async (tx) => {
      const row = await auditRepo.latestByAction(
        tx,
        AUDIT_CHAIN_VERIFIED_ACTION,
      );
      // TIM-008: an inspector's look at the integrity check is logged too.
      await logInspectorRead(auditRepo, tx, user, {
        action: "inspector.audit_chain_status_access",
        resourceType: "audit_log",
        metadata: { found: row !== null },
      });
      return row;
    });
    // Stored by the worker; anything that does not parse is reported as no
    // usable run rather than as a verified chain.
    const parsed = AuditChainVerificationSchema.omit({
      verifiedAt: true,
    }).safeParse(last?.metadata);
    return c.json(
      {
        lastRun:
          last && parsed.success
            ? { ...parsed.data, verifiedAt: last.createdAt.toISOString() }
            : null,
      },
      200,
      { "Cache-Control": "no-store" },
    );
  });

  // ADM-002: every entry the filters of GET /audit match, as CSV. The export
  // is audited with its filter ids, dates and row count only, never the rows:
  // as audit.export, or as inspector.audit_log_export when an auditor
  // (labour inspector) downloads it (TIM-008), so the four-year purge floor
  // of inspector.* entries keeps it (migration 0080).
  router.get("/audit/export", exportAuth, async (c) => {
    const user = c.get("user");
    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "audit.read",
    );
    if (!allowed) return forbiddenAuditProblem(c);

    const filters = parseQuery(c, ExportAuditLogQuerySchema);
    const tenant = { organizationId: user.organizationId, userId: user.id };
    const readPage = (tx: TenantTx, before?: AuditLogPageRow) =>
      auditRepo.list(
        tx,
        {
          ...filters,
          limit: EXPORT_PAGE_SIZE,
          before: before && { createdAt: before.createdAtExact, id: before.id },
        },
        EXPORT_PAGE_SIZE,
      );

    // The first page is read before the export's own entry is written, and
    // later pages only go back in time, so the file never includes it or
    // anything logged while the download runs. rowCount is the number of
    // matching entries at this moment.
    let page = await withTenant(sql, tenant, async (tx) => {
      const first = await readPage(tx);
      const metadata = {
        rowCount: await auditRepo.count(tx, filters),
        ...(filters.actorId ? { actorId: filters.actorId } : {}),
        ...(filters.resourceId ? { resourceId: filters.resourceId } : {}),
        ...(filters.from ? { from: filters.from } : {}),
        ...(filters.to ? { to: filters.to } : {}),
      };
      const inspectorEntry = await logInspectorRead(auditRepo, tx, user, {
        action: "inspector.audit_log_export",
        resourceType: "audit_log",
        metadata: {
          ...metadata,
          ...(filters.resourceType
            ? { resourceType: filters.resourceType }
            : {}),
        },
      });
      if (!inspectorEntry) {
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "audit.export",
          resourceType: "audit_log",
          metadata,
        });
      }
      return first;
    });

    // Streamed page by page, each in its own short transaction: memory stays
    // at one page and no connection is held while the client downloads.
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(csvDocument(EXPORT_COLUMNS, [])));
      },
      async pull(controller) {
        if (page.length > 0) {
          controller.enqueue(encoder.encode(csvRows(page)));
        }
        const last = page.at(-1);
        if (!last || page.length < EXPORT_PAGE_SIZE) {
          controller.close();
          return;
        }
        page = await withTenant(sql, tenant, (tx) => readPage(tx, last));
      },
    });
    return c.body(stream, 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    });
  });

  return router;
}
