// Blackout period routes (LEA-007).
import type { Hono } from "hono";
import {
  type AuthUser,
  CreateBlackoutPeriodSchema,
  ListBlackoutPeriodsQuerySchema,
} from "@librehr/contracts";
import { withTenant } from "@librehr/db";
import { requireAuth } from "../../middleware/auth.js";
import { NotFoundError } from "../../errors/index.js";
import { resolvePolicyContext } from "../../policies/context.js";
import {
  IdParamSchema,
  parseJsonBody,
  parseParams,
  parseQuery,
} from "../../lib/validate.js";
import {
  canManageBlackout,
  mayManageBlackouts,
} from "../../policies/leave-blackouts.js";
import { type LeaveRouteDeps, blackoutForbidden } from "./shared.js";

export function registerLeaveBlackoutRoutes(
  router: Hono,
  deps: LeaveRouteDeps,
) {
  const { sql, leaveRepo, auditRepo, departmentRepo } = deps;

  // 10. GET /leave/blackouts - List blackout periods (LEA-007)
  router.get("/leave/blackouts", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { departmentId: deptId } = parseQuery(
      c,
      ListBlackoutPeriodsQuerySchema,
    );

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return leaveRepo.listBlackoutPeriods(tx, deptId);
      },
    );

    return c.json(
      result.map((b) => ({
        ...b,
        createdAt: b.createdAt.toISOString(),
      })),
    );
  });

  // 11. POST /leave/blackouts - Create a blackout period (LEA-007)
  router.post("/leave/blackouts", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const data = await parseJsonBody(c, CreateBlackoutPeriodSchema);
    if (!mayManageBlackouts(user)) throw blackoutForbidden();

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const department = data.departmentId
          ? await departmentRepo.findById(tx, data.departmentId)
          : null;
        // A foreign id finds nothing under RLS: same 404 as an unknown one.
        if (data.departmentId && !department)
          throw new NotFoundError({
            code: "DEPARTMENT_NOT_FOUND",
            detail: "Department not found",
          });
        const ctx = await resolvePolicyContext(c, tx);
        if (!canManageBlackout(ctx, department)) throw blackoutForbidden();

        const item = await leaveRepo.createBlackoutPeriod(tx, data);
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "leave.blackout.create",
          resourceType: "blackout_period",
          resourceId: item.id,
          metadata: {
            departmentId: item.departmentId,
            // Ids and dates only: the free-text reason stays on the blackout.
            startDate: data.startDate,
            endDate: data.endDate,
          },
        });
        return item;
      },
    );

    return c.json(
      {
        ...created,
        createdAt: created.createdAt.toISOString(),
      },
      201,
    );
  });

  // 11b. DELETE /leave/blackouts/:id - Remove a blackout period (LEA-007)
  router.delete("/leave/blackouts/:id", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id } = parseParams(c, IdParamSchema, {
      code: "BLACKOUT_NOT_FOUND",
      detail: "Blackout period not found",
    });
    if (!mayManageBlackouts(user)) throw blackoutForbidden();

    await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const blackout = await leaveRepo.findBlackoutPeriodById(tx, id);
        if (!blackout)
          throw new NotFoundError({
            code: "BLACKOUT_NOT_FOUND",
            detail: "Blackout period not found",
          });
        // A blackout whose department was deleted still covers nobody it
        // can be scoped to, so only org.write may remove it.
        const department = blackout.departmentId
          ? await departmentRepo.findById(tx, blackout.departmentId)
          : null;
        const ctx = await resolvePolicyContext(c, tx);
        const allowed =
          blackout.departmentId && !department
            ? canManageBlackout(ctx, null)
            : canManageBlackout(ctx, department);
        if (!allowed) throw blackoutForbidden();

        await leaveRepo.deleteBlackoutPeriod(tx, id);
        // Ids and dates only: the free-text reason stays out of the log.
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "leave.blackout.delete",
          resourceType: "blackout_period",
          resourceId: id,
          metadata: {
            departmentId: blackout.departmentId,
            startDate: blackout.startDate,
            endDate: blackout.endDate,
          },
        });
      },
    );

    return c.json({ success: true });
  });
}
