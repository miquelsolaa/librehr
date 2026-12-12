// Self-service profile and kiosk PIN endpoints (EMP-005, TIM-010), split from employees.ts.
import {
  type AuthUser,
  createProblemDetails,
  SelfServiceUpdateSchema,
  SetEmployeePinSchema,
} from "@librehr/contracts";
import { hashKioskPin } from "@librehr/core";
import { withTenant } from "@librehr/db";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { canOnEmployee, resolvePolicyContext } from "../policies/context.js";
import { toEmployeeProfile } from "../policies/employee-visibility.js";
import type { Hono } from "hono";
import type { EmployeeRoutesContext } from "./employees-context.js";

export function registerSelfServiceRoutes(
  router: Hono,
  ctx: EmployeeRoutesContext,
): void {
  const { sql, employeeRepo, auditRepo } = ctx;
  // Self-Service Profile Update (EMP-005)
  router.patch("/people/:id/self-service", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id: employeeId } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });

    const input = await parseJsonBody(c, SelfServiceUpdateSchema, {
      code: "VALIDATION_FAILED",
    });

    const updated = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const current = await employeeRepo.findById(tx, employeeId);
        if (!current) return null;

        // Verify that the user is editing their own employee profile or is HR/Admin
        const isSelf = current.userId === user.id;
        const isAdminOrHr = canOnEmployee(
          await resolvePolicyContext(c, tx),
          "employee.write",
          current,
        );

        if (!isSelf && !isAdminOrHr) {
          return "FORBIDDEN";
        }

        const res = await employeeRepo.updateSelfService(tx, employeeId, input);

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "employee.self_service_update",
          resourceType: "employee",
          resourceId: employeeId,
          // Field names only: the values are contact data (PII).
          metadata: {
            fields: Object.keys(input),
            isSelf,
          },
        });

        return res;
      },
    );

    if (updated === "FORBIDDEN") {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You can only update your own employee profile",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    if (!updated) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Employee not found",
        code: "NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(toEmployeeProfile(updated, "full"));
  });

  // TIM-010: Set or update employee Kiosk PIN
  router.patch("/people/:id/pin", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id: employeeId } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });
    const input = await parseJsonBody(c, SetEmployeePinSchema, {
      code: "VALIDATION_FAILED",
    });

    // scrypt is deliberately slow: hash before opening the transaction.
    const pinHash = await hashKioskPin(input.pin);

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const emp = await employeeRepo.findById(tx, employeeId);
        if (!emp) return null;

        // TIM-010: the PIN is a clock-in credential, so besides the employee
        // only someone who may edit their record sets it (ADM-001).
        const isSelf = emp.userId === user.id;
        if (
          !isSelf &&
          !canOnEmployee(
            await resolvePolicyContext(c, tx),
            "employee.write",
            emp,
          )
        ) {
          return "FORBIDDEN";
        }

        // TIM-010: the badge is not touched here; HR/admin assign it via
        // PUT /people/:id/badge (employee-badge.ts).
        await employeeRepo.setKioskPin(tx, employeeId, pinHash, null);

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "employee.kiosk_pin_updated",
          resourceType: "employee",
          resourceId: employeeId,
        });

        return { success: true };
      },
    );

    if (result === "FORBIDDEN") {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to change this PIN",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    if (!result) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Employee not found",
        code: "NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(result);
  });
}
