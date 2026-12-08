import { Hono } from "hono";
import { every } from "hono/combine";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  ListEmployeesQuerySchema,
} from "@librehr/contracts";
import { csvDocument } from "@librehr/core";
import {
  AuditRepository,
  EmployeeRepository,
  withTenant,
  type EmployeeListItem,
} from "@librehr/db";
import { ForbiddenError } from "../errors/index.js";
import { businessToday } from "../lib/business-date.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import { requireAuth } from "../middleware/auth.js";
import { createUserRateLimiter } from "../middleware/rate-limit.js";
import { permissionScope } from "../policies/can.js";
import { resolvePolicyContext } from "../policies/context.js";

/** Rows per repository page while the export collects the whole filtered set. */
const EXPORT_PAGE_SIZE = 100;

export interface EmployeeExportRouteOptions {
  rateLimitStore: RateLimitStore;
  trustProxy?: number | undefined;
  /** Per-user limit; 10 per minute like the other exports unless overridden. */
  rateLimit?: { windowMs: number; max: number } | undefined;
}

/**
 * EMP-001 directory export. Same filters as `GET /v1/employees`, and the same
 * directory fields: no contact data beyond the directory, and none of the
 * sensitive fields (national id, IBAN, birth date, address), which stay behind
 * the audited reveal flow (EMP-004).
 *
 * Only organization- and reports-scoped readers may export. Self-scoped
 * employees can read the directory but do not get the whole list as a file.
 * Runs in the caller's tenant only; the organization is never read from the
 * request. Each export writes an audit entry with counts and filter ids, never
 * the search text or the rows.
 */
export function createEmployeeExportRoutes(
  sql: Sql,
  options: EmployeeExportRouteOptions,
) {
  const router = new Hono();
  const employeeRepo = new EmployeeRepository();
  const auditRepo = new AuditRepository();
  const exportAuth = every(
    requireAuth,
    createUserRateLimiter(
      "employees.export.user",
      options.rateLimitStore,
      options.rateLimit ?? { windowMs: 60_000, max: 10 },
      options.trustProxy,
    ),
  );

  // Registered before GET /employees/:id so "export" is not read as an id.
  router.get("/employees/export", exportAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const parsed = ListEmployeesQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const problem = createProblemDetails({
        status: 400,
        title: "Bad Request",
        detail: parsed.error.issues.map((e) => e.message).join(", "),
        code: "VALIDATION_FAILED",
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }
    const filters = parsed.data;

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const policy = await resolvePolicyContext(c, tx);
        const scope = permissionScope(policy, "employee.read");
        if (scope !== "organization" && scope !== "reports") {
          throw new ForbiddenError({
            detail: "You do not have permission to export the directory",
          });
        }
        const asOf = await businessToday(c, tx);
        const rows: EmployeeListItem[] = [];
        for (let page = 1; ; page++) {
          const batch = await employeeRepo.list(tx, {
            ...filters,
            page,
            pageSize: EXPORT_PAGE_SIZE,
            membership: filters.membership ?? "any",
            asOf,
          });
          rows.push(...batch.items);
          if (
            batch.items.length === 0 ||
            page * EXPORT_PAGE_SIZE >= batch.total
          )
            break;
        }
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "employee.directory_export",
          resourceType: "employee",
          metadata: {
            rowCount: rows.length,
            ...(filters.departmentId
              ? { departmentId: filters.departmentId }
              : {}),
            ...(filters.groupId ? { groupId: filters.groupId } : {}),
            ...(filters.locationId ? { locationId: filters.locationId } : {}),
            ...(filters.status ? { status: filters.status } : {}),
          },
        });
        return { rows, asOf };
      },
    );

    const csv = csvDocument(
      [
        "id",
        "first_name",
        "last_name",
        "preferred_name",
        "email",
        "status",
        "department",
        "location",
        "job_title",
        "manager",
        "secondary_memberships",
      ],
      result.rows.map((row) => [
        row.id,
        row.firstName,
        row.lastName,
        row.preferredName,
        row.email,
        row.status,
        row.departmentName,
        row.locationName,
        row.jobTitle,
        row.managerName,
        row.secondaryMemberships.map((m) => m.name).join("; "),
      ]),
    );
    return c.body(csv, 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="employees-${result.asOf}.csv"`,
      "Cache-Control": "no-store",
    });
  });

  return router;
}
