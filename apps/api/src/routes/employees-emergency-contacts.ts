// Emergency contact endpoints (EMP-002), split from employees.ts.
import {
  type AuthUser,
  CreateEmergencyContactSchema,
} from "@librehr/contracts";
import { withTenant, type TenantTx } from "@librehr/db";
import { z } from "zod";
import { ForbiddenError, NotFoundError } from "../errors/index.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { permissionScope } from "../policies/can.js";
import { canOnEmployee, resolvePolicyContext } from "../policies/context.js";
import type { Hono } from "hono";
import type { EmployeeRoutesContext } from "./employees-context.js";

export function registerEmergencyContactRoutes(
  router: Hono,
  ctx: EmployeeRoutesContext,
): void {
  const { sql, employeeRepo, emergencyRepo, auditRepo } = ctx;
  // Emergency contacts (EMP-002) are personal data: the employee themselves
  // and organization-scoped HR/admin only, not managers or colleagues.
  const requireContactAccess = async (
    c: import("hono").Context,
    tx: TenantTx,
    employeeId: string,
    permission: "employee.read" | "employee.write",
  ) => {
    const ctx = await resolvePolicyContext(c, tx);
    const emp = await employeeRepo.findById(tx, employeeId);
    if (!emp) throw new NotFoundError({ detail: "Employee not found" });
    const isSelf = ctx.employeeId === emp.id;
    const isHr =
      permissionScope(ctx, permission) === "organization" &&
      canOnEmployee(ctx, permission, emp);
    if (!isSelf && !isHr) {
      throw new ForbiddenError({
        detail: "You can only manage your own emergency contacts",
      });
    }
  };

  router.get("/people/:id/emergency-contacts", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id: employeeId } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });

    const contacts = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        await requireContactAccess(c, tx, employeeId, "employee.read");
        return emergencyRepo.findByEmployeeId(tx, employeeId);
      },
    );

    return c.json(contacts);
  });

  router.post("/people/:id/emergency-contacts", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id: employeeId } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });

    const input = await parseJsonBody(c, CreateEmergencyContactSchema, {
      code: "VALIDATION_FAILED",
    });

    const contact = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        await requireContactAccess(c, tx, employeeId, "employee.write");
        const created = await emergencyRepo.create(tx, {
          employeeId,
          ...input,
        });

        // Ids only: the contact's name is third-party personal data.
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "employee.emergency_contact_created",
          resourceType: "emergency_contact",
          resourceId: created.id,
          metadata: { employeeId },
        });

        return created;
      },
    );

    return c.json(contact, 201);
  });

  router.delete(
    "/people/:id/emergency-contacts/:contactId",
    requireAuth,
    async (c) => {
      const user = (c.get as (key: string) => unknown)("user") as AuthUser;
      const { id: employeeId, contactId } = parseParams(
        c,
        z.object({ id: z.guid(), contactId: z.guid() }),
        { detail: "Emergency contact not found" },
      );

      await withTenant(
        sql,
        { organizationId: user.organizationId, userId: user.id },
        async (tx) => {
          await requireContactAccess(c, tx, employeeId, "employee.write");
          const existing = await emergencyRepo.findById(tx, contactId);
          if (!existing || existing.employeeId !== employeeId) {
            throw new NotFoundError({ detail: "Emergency contact not found" });
          }
          await emergencyRepo.delete(tx, contactId);
          await auditRepo.log(tx, {
            actorId: user.id,
            action: "employee.emergency_contact_deleted",
            resourceType: "emergency_contact",
            resourceId: contactId,
          });
        },
      );

      return c.json({ success: true });
    },
  );
}
