import { Hono, type Context } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  ListAuditLogQuerySchema,
} from "@librehr/contracts";
import { csvDocument } from "@librehr/core";
import { withTenant, AuditRepository } from "@librehr/db";
import { parseQuery } from "../lib/validate.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import { requireAuth } from "../middleware/auth.js";
import { every } from "hono/combine";
import { createUserRateLimiter } from "../middleware/rate-limit.js";
import { can } from "../policies/can.js";

export interface AuditRouteOptions {
  rateLimitStore: RateLimitStore;
  trustProxy?: number | undefined;
  /** Per-user limit of the ADM-002 export; 10 per minute unless overridden. */
  exportRateLimit?: { windowMs: number; max: number } | undefined;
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
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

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

    const filters = parseQuery(c, ListAuditLogQuerySchema);

    const logs = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return auditRepo.list(tx, filters);
      },
    );

    return c.json(logs);
  });

  // ADM-002: the same filtered query as GET /audit, as CSV. The export is
  // audited with its filter ids and row count only, never the rows.
  router.get("/audit/export", exportAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "audit.read",
    );
    if (!allowed) return forbiddenAuditProblem(c);

    const filters = parseQuery(c, ListAuditLogQuerySchema);

    const rows = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const logs = await auditRepo.list(tx, filters);
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "audit.export",
          resourceType: "audit_log",
          metadata: {
            rowCount: logs.length,
            ...(filters.actorId ? { actorId: filters.actorId } : {}),
            ...(filters.resourceId ? { resourceId: filters.resourceId } : {}),
          },
        });
        return logs;
      },
    );

    const csv = csvDocument(
      [
        "id",
        "created_at",
        "actor_id",
        "action",
        "resource_type",
        "resource_id",
        "metadata",
      ],
      rows.map((row) => [
        row.id,
        row.createdAt.toISOString(),
        row.actorId,
        row.action,
        row.resourceType,
        row.resourceId,
        row.metadata ? JSON.stringify(row.metadata) : null,
      ]),
    );
    return c.body(csv, 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    });
  });

  return router;
}
