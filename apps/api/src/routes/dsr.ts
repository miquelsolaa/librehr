import { Hono } from "hono";
import { every } from "hono/combine";
import type { Sql } from "postgres";
import { type AuthUser, createProblemDetails } from "@librehr/contracts";
import {
  withTenant,
  EmployeeRepository,
  DsrRepository,
  AuditRepository,
} from "@librehr/db";
import { IdParamSchema, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { createUserRateLimiter } from "../middleware/rate-limit.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import { canOnEmployee, resolvePolicyContext } from "../policies/context.js";

/** Default DSR export rate limit per user: 5 per minute. */
export const DEFAULT_DSR_EXPORT_RATE_LIMIT = { windowMs: 60_000, max: 5 };

export interface DsrRouteOptions {
  /** Shared store of the rate limit. */
  rateLimitStore: RateLimitStore;
  /** TRUST_PROXY: reverse-proxy hops whose X-Forwarded-For entries are trusted. */
  trustProxy?: number | undefined;
  /** Overrides DEFAULT_DSR_EXPORT_RATE_LIMIT (tests). */
  rateLimit?: { windowMs: number; max: number } | undefined;
}

export function createDsrRoutes(sql: Sql, options: DsrRouteOptions) {
  const router = new Hono();
  // Each export gathers everything stored about one employee. requireAuth,
  // then the per-user limit, before the id is read or access is checked.
  const exportAuth = every(
    requireAuth,
    createUserRateLimiter(
      "dsr.export.user",
      options.rateLimitStore,
      options.rateLimit ?? DEFAULT_DSR_EXPORT_RATE_LIMIT,
      options.trustProxy,
    ),
  );
  const empRepo = new EmployeeRepository();
  const dsrRepo = new DsrRepository();
  const auditRepo = new AuditRepository();

  // GET /employees/:id/dsr-export - GDPR Art. 15/20 Machine-readable DSR Export (ADM-004)
  router.get("/employees/:id/dsr-export", exportAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id: employeeId } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });

    const data = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // Unknown and other-tenant ids are 404 for everyone: RLS hides them.
        const subject = await empRepo.findById(tx, employeeId);
        if (!subject) return null;

        // ADM-004: the data subject themselves, or a role that may read the
        // employee's sensitive data (ADM-001).
        const ctx = await resolvePolicyContext(c, tx);
        if (
          ctx.employeeId !== subject.id &&
          !canOnEmployee(ctx, "employee.read_sensitive", subject)
        ) {
          return "FORBIDDEN";
        }

        const dump = await dsrRepo.exportEmployeeData(tx, employeeId);
        if (dump) {
          await auditRepo.log(tx, {
            actorId: user.id,
            action: "employee.dsr_export",
            resourceType: "employee",
            resourceId: employeeId,
          });
        }
        return dump;
      },
    );

    if (data === "FORBIDDEN") {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Cannot access other employee's DSR export",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    if (!data) {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "Employee not found",
          code: "NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }

    return c.json(data);
  });

  return router;
}
