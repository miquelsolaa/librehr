import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  EmployeeImportRequestSchema,
} from "@librehr/contracts";
import { departmentNameKey, validateEmployeeCsv } from "@librehr/core";
import {
  withTenant,
  EmployeeRepository,
  DepartmentRepository,
  LocationRepository,
  AuditRepository,
} from "@librehr/db";
import { businessToday } from "../lib/business-date.js";
import { parseJsonBody } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import { createUserRateLimiter } from "../middleware/rate-limit.js";
import { can, roleContext } from "../policies/can.js";

/** Default import rate limit per user: dry runs are repeated while fixing a file. */
export const DEFAULT_EMPLOYEE_IMPORT_RATE_LIMIT = { windowMs: 60_000, max: 10 };

export interface EmployeeImportRouteOptions {
  /** Shared store of the rate limit. */
  rateLimitStore: RateLimitStore;
  /** TRUST_PROXY: reverse-proxy hops whose X-Forwarded-For entries are trusted. */
  trustProxy?: number | undefined;
  /** Overrides DEFAULT_EMPLOYEE_IMPORT_RATE_LIMIT (tests). */
  rateLimit?: { windowMs: number; max: number } | undefined;
}

export function createEmployeeImportRoutes(
  sql: Sql,
  options: EmployeeImportRouteOptions,
) {
  const router = new Hono();
  // Each import validates and writes a whole CSV in one transaction.
  const importLimit = createUserRateLimiter(
    "employees.import.user",
    options.rateLimitStore,
    options.rateLimit ?? DEFAULT_EMPLOYEE_IMPORT_RATE_LIMIT,
    options.trustProxy,
  );
  const empRepo = new EmployeeRepository();
  const deptRepo = new DepartmentRepository();
  const locRepo = new LocationRepository();
  const auditRepo = new AuditRepository();

  // POST /employees/import - Atomic CSV Employee Import (EMP-006)
  router.post("/employees/import", requireAuth, importLimit, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    // Creates records across the organization, so it needs organization-wide
    // employee.write (ADM-001).
    if (!can(roleContext(user), "employee.write")) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Employee bulk import requires admin role",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const body = await parseJsonBody(c, EmployeeImportRequestSchema);
    // ORG-007 (ADR 0008 decision 13): every row needs a known primary
    // department, checked in the dry run too.
    const departments = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      (tx) => deptRepo.findMany(tx),
    );
    const deptMap = new Map<string, string>(
      departments.map((d) => [departmentNameKey(d.name), d.id]),
    );
    const validationReport = validateEmployeeCsv(body.csvContent, {
      knownDepartmentNames: new Set(deptMap.keys()),
    });

    // If invalid or dryRun=true, return report without modifying database
    if (!validationReport.valid || body.dryRun) {
      return c.json({
        valid: validationReport.valid,
        totalRows: validationReport.totalRows,
        validRowsCount: validationReport.validRowsCount,
        errors: validationReport.errors,
        importedCount: 0,
      });
    }

    // Atomic application: if any error occurs during insertion, everything rolls back
    const importedCount = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const locations = await locRepo.findLocations(tx);

        // Rows without a start date start today in the import location's zone.
        const locationId = locations[0]?.id ?? null;
        const today = await businessToday(c, tx, locationId);

        for (const row of validationReport.parsedRows) {
          // Validated above: present and known.
          const deptId = deptMap.get(departmentNameKey(row.departmentName!));

          await empRepo.create(tx, {
            firstName: row.firstName,
            lastName: row.lastName,
            email: row.email,
            nationalId: row.nationalId ?? "00000000T",
            iban: row.iban ?? null,
            jobTitle: row.jobTitle ?? "Employee",
            departmentId: deptId,
            locationId,
            startDate: row.startDate ?? today,
            employmentType: "indefinido",
          });
        }

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "employee.bulk_import",
          resourceType: "employee",
          resourceId: user.organizationId,
          metadata: { importedCount: validationReport.parsedRows.length },
        });

        return validationReport.parsedRows.length;
      },
    );

    return c.json({
      valid: true,
      totalRows: validationReport.totalRows,
      validRowsCount: validationReport.validRowsCount,
      errors: [],
      importedCount,
    });
  });

  return router;
}
