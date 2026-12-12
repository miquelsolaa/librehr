import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  ListEmployeesQuerySchema,
  CreateEmployeeRequestSchema,
} from "@librehr/contracts";
import { validateSpanishId, validateIban } from "@librehr/core";
import {
  withTenant,
  EmployeeRepository,
  AuditRepository,
  EmergencyContactRepository,
  AccessRevocationRepository,
  EmployeeMembershipRepository,
  SsoRepository,
} from "@librehr/db";
import { ForbiddenError, NotFoundError } from "../errors/index.js";
import {
  requireDepartmentInTenant,
  requireEmployeeInTenant,
  requireLocationInTenant,
} from "../lib/tenant-refs.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { businessToday } from "../lib/business-date.js";
import { requireAuth } from "../middleware/auth.js";
import { can } from "../policies/can.js";
import { resolvePolicyContext } from "../policies/context.js";
import {
  canSeeDirectory,
  employeeProfileView,
  toDirectoryEntry,
  toEmployeeProfile,
} from "../policies/employee-visibility.js";

import {
  MANAGER_NOT_FOUND,
  type EmployeeRoutesContext,
} from "./employees-context.js";
import { registerEmergencyContactRoutes } from "./employees-emergency-contacts.js";
import { registerUpdateRoute } from "./employees-update.js";
import { registerLifecycleRoutes } from "./employees-lifecycle.js";
import { registerOrgChartRoutes } from "./employees-org-chart.js";
import { registerSelfServiceRoutes } from "./employees-self-service.js";

export interface EmployeeRouteOptions {
  /** TRUST_PROXY: hops whose X-Forwarded-For entries are believed. */
  trustProxy?: number | undefined;
}

export function createEmployeeRoutes(
  sql: Sql,
  options: EmployeeRouteOptions = {},
) {
  const trustProxy = options.trustProxy ?? 0;
  const router = new Hono();
  const employeeRepo = new EmployeeRepository();
  const auditRepo = new AuditRepository();
  const emergencyRepo = new EmergencyContactRepository();
  const accessRevocationRepo = new AccessRevocationRepository();
  const membershipRepo = new EmployeeMembershipRepository();
  const ssoRepo = new SsoRepository();
  const ctx: EmployeeRoutesContext = {
    sql,
    trustProxy,
    employeeRepo,
    auditRepo,
    emergencyRepo,
    accessRevocationRepo,
    membershipRepo,
    ssoRepo,
  };

  // EMP-001 directory: visible to anyone holding employee.read at any scope,
  // limited to directory fields whatever the caller's scope.
  router.get("/employees", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const queryParse = ListEmployeesQuerySchema.safeParse(c.req.query());
    if (!queryParse.success) {
      const problem = createProblemDetails({
        status: 400,
        title: "Bad Request",
        detail: queryParse.error.issues.map((e) => e.message).join(", "),
        code: "VALIDATION_FAILED",
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }

    const filters = queryParse.data;

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        if (!canSeeDirectory(await resolvePolicyContext(c, tx))) {
          throw new ForbiddenError({
            detail: "You do not have permission to view employees",
          });
        }
        // ORG-007: memberships are read on today's business date, and the
        // department filter matches secondary memberships unless asked not to.
        return employeeRepo.list(tx, {
          ...filters,
          membership: filters.membership ?? "any",
          asOf: await businessToday(c, tx),
        });
      },
    );

    return c.json(
      {
        items: result.items.map(toDirectoryEntry),
        total: result.total,
        page: filters.page,
        pageSize: filters.pageSize,
      },
      200,
      { "Cache-Control": "private, no-store" },
    );
  });

  router.post("/employees", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "employee.write",
    );

    if (!allowed) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to create employees",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const data = await parseJsonBody(c, CreateEmployeeRequestSchema, {
      code: "VALIDATION_FAILED",
    });

    // Domain validation for Spanish DNI/NIE and IBAN
    if (data.nationalId && !validateSpanishId(data.nationalId).valid) {
      const problem = createProblemDetails({
        status: 422,
        title: "Unprocessable Entity",
        detail: "Invalid Spanish DNI/NIE number or control letter",
        code: "INVALID_NATIONAL_ID",
      });
      return c.json(problem, 422, {
        "Content-Type": "application/problem+json",
      });
    }

    if (data.iban && !validateIban(data.iban).valid) {
      const problem = createProblemDetails({
        status: 422,
        title: "Unprocessable Entity",
        detail: "Invalid IBAN format or checksum",
        code: "INVALID_IBAN",
      });
      return c.json(problem, 422, {
        "Content-Type": "application/problem+json",
      });
    }

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        await requireDepartmentInTenant(tx, data.departmentId);
        if (data.managerId)
          await requireEmployeeInTenant(tx, data.managerId, MANAGER_NOT_FOUND);
        if (data.locationId) await requireLocationInTenant(tx, data.locationId);
        const emp = await employeeRepo.create(tx, {
          firstName: data.firstName,
          lastName: data.lastName,
          email: data.email,
          preferredName: data.preferredName ?? null,
          phone: data.phone ?? null,
          address: data.address ?? null,
          birthDate: data.birthDate ?? null,
          departmentId: data.departmentId,
          managerId: data.managerId ?? null,
          locationId: data.locationId ?? null,
          jobTitle: data.jobTitle,
          employmentType: data.employmentType,
          workingHoursPerWeek: data.workingHoursPerWeek,
          startDate: data.startDate,
          nationalId: data.nationalId,
          iban: data.iban,
        });

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "employee.create",
          resourceType: "employee",
          resourceId: emp.id,
        });

        return emp;
      },
    );

    return c.json(toEmployeeProfile(created, "full"), 201);
  });

  registerOrgChartRoutes(router, ctx);

  // EMP-004: field-level visibility by relationship; never ciphertext.
  router.get("/employees/:id", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });

    const profile = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const emp = await employeeRepo.findById(tx, id);
        if (!emp) throw new NotFoundError({ detail: "Employee not found" });
        const view = employeeProfileView(
          await resolvePolicyContext(c, tx),
          emp,
        );
        if (!view) {
          throw new ForbiddenError({
            detail: "Access denied to this employee record",
          });
        }
        return toEmployeeProfile(emp, view);
      },
    );

    return c.json(profile);
  });

  registerUpdateRoute(router, ctx);

  registerLifecycleRoutes(router, ctx);
  registerEmergencyContactRoutes(router, ctx);
  registerSelfServiceRoutes(router, ctx);

  return router;
}
