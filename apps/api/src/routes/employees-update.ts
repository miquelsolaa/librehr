// Employee update endpoint (EMP-001, EMP-004), split from employees.ts.
import {
  createProblemDetails,
  UpdateEmployeeRequestSchema,
} from "@librehr/contracts";
import { validateSpanishId, validateIban } from "@librehr/core";
import {} from "@librehr/db";
import { NotFoundError, ValidationError } from "../errors/index.js";
import { endSecondariesInNewPrimary } from "../lib/primary-department.js";
import {
  requireDepartmentInTenant,
  requireEmployeeInTenant,
  requireLocationInTenant,
} from "../lib/tenant-refs.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { can } from "../policies/can.js";
import { toEmployeeProfile } from "../policies/employee-visibility.js";
import type { Hono } from "hono";
import {
  MANAGER_NOT_FOUND,
  type EmployeeRoutesContext,
} from "./employees-context.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { queueWebhookEvent } from "../lib/webhook-outbox.js";
export function registerUpdateRoute(
  router: Hono,
  ctx: EmployeeRoutesContext,
): void {
  const { sql, employeeRepo, auditRepo } = ctx;
  router.patch("/employees/:id", requireAuth, async (c) => {
    const user = c.get("user");
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "employee.write",
      {
        organizationId: user.organizationId,
        employeeId: id,
      },
    );

    if (!allowed) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to modify this employee",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const data = await parseJsonBody(c, UpdateEmployeeRequestSchema, {
      code: "VALIDATION_FAILED",
    });

    if (data.nationalId && !validateSpanishId(data.nationalId).valid) {
      const problem = createProblemDetails({
        status: 422,
        title: "Unprocessable Entity",
        detail: "Invalid Spanish DNI/NIE",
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
        detail: "Invalid IBAN",
        code: "INVALID_IBAN",
      });
      return c.json(problem, 422, {
        "Content-Type": "application/problem+json",
      });
    }

    if (data.managerId === id)
      throw new ValidationError({
        status: 422,
        code: "SELF_MANAGER",
        detail: "An employee cannot be their own manager",
      });

    const updated = await withUserTenant(sql, user, async (tx) => {
      const current = await employeeRepo.findById(tx, id);
      if (!current) {
        throw new NotFoundError({ detail: "Employee not found" });
      }
      // Only a changed reference is checked, so a record is never locked
      // out of edits by a value it already holds.
      if (data.managerId && data.managerId !== current.managerId)
        await requireEmployeeInTenant(tx, data.managerId, MANAGER_NOT_FOUND);
      if (data.locationId && data.locationId !== current.locationId)
        await requireLocationInTenant(tx, data.locationId);
      // ADR 0008 decision 13: employees stored without a primary
      // department are tolerated until edited; an edit must supply one.
      if (data.departmentId === undefined && current.departmentId === null)
        throw new ValidationError({
          status: 422,
          code: "PRIMARY_DEPARTMENT_REQUIRED",
          detail: "Choose a primary department for this employee",
        });
      if (
        data.departmentId !== undefined &&
        data.departmentId !== current.departmentId
      ) {
        await requireDepartmentInTenant(tx, data.departmentId);
        await endSecondariesInNewPrimary(c, tx, {
          employeeId: id,
          departmentId: data.departmentId,
          actorId: user.id,
        });
      }
      const result = await employeeRepo.update(tx, id, data);
      await auditRepo.log(tx, {
        actorId: user.id,
        action: "employee.update",
        resourceType: "employee",
        resourceId: id,
        // ADM-002: which fields were sent (a DNI/NIE or IBAN change is told
        // apart from a phone fix), never their values.
        metadata: {
          fields: Object.entries(data)
            .filter(([, value]) => value !== undefined)
            .map(([field]) => field)
            .sort(),
        },
      });
      await queueWebhookEvent(tx, "employee.updated", { employeeId: id });
      return result;
    });

    return c.json(toEmployeeProfile(updated, "full"));
  });
}
