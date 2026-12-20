import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  createProblemDetails,
  CreateScheduleAssignmentSchema,
} from "@librehr/contracts";
import {
  ScheduleRepository,
  EmployeeRepository,
  AuditRepository,
} from "@librehr/db";
import { businessToday } from "../lib/business-date.js";
import { requireAuth } from "../middleware/auth.js";
import { ForbiddenError } from "../errors/index.js";
import { can, permissionScope, roleContext } from "../policies/can.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
export function createScheduleRoutes(sql: Sql) {
  const router = new Hono();
  const scheduleRepo = new ScheduleRepository();
  const employeeRepo = new EmployeeRepository();
  const auditRepo = new AuditRepository();

  // 1. GET /schedules - List organization schedules
  router.get("/schedules", requireAuth, async (c) => {
    const user = c.get("user");

    if (!permissionScope(roleContext(user), "time.clock")) {
      throw new ForbiddenError({
        detail: "You cannot view schedule definitions",
      });
    }
    const schedules = await withUserTenant(sql, user, async (tx) => {
      return scheduleRepo.list(tx);
    });

    return c.json(schedules);
  });

  // 2. GET /schedules/my-schedule - Active schedule for current employee
  router.get("/schedules/my-schedule", requireAuth, async (c) => {
    const user = c.get("user");

    const data = await withUserTenant(sql, user, async (tx) => {
      const emp = await employeeRepo.findByUserId(tx, user.id);
      if (!emp) return null;
      return scheduleRepo.getForEmployee(
        tx,
        emp.id,
        await businessToday(c, tx, emp.locationId),
      );
    });

    if (!data) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "No schedule configured for employee",
        code: "SCHEDULE_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(data);
  });

  router.post("/schedules/assignments", requireAuth, async (c) => {
    const user = c.get("user");
    if (
      !can(
        {
          userId: user.id,
          organizationId: user.organizationId,
          role: user.role,
        },
        "org.write",
      )
    )
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Permission denied",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    const parsed = CreateScheduleAssignmentSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success)
      return c.json(
        createProblemDetails({
          status: 400,
          title: "Validation failed",
          detail: "Invalid schedule configuration",
          code: "VALIDATION_FAILED",
        }),
        400,
        { "Content-Type": "application/problem+json" },
      );
    const result = await withUserTenant(sql, user, async (tx) => {
      const created = await scheduleRepo.createAssignment(tx, parsed.data);
      if (typeof created === "string") return created;
      if (created.previousAssignmentId) {
        // The replaced assignment's end date is the only change to it.
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "schedule.assignment.close",
          resourceType: "employee_schedule",
          resourceId: created.previousAssignmentId,
          metadata: {
            employeeId: parsed.data.employeeId,
            effectiveTo: created.previousEffectiveTo,
          },
        });
      }
      await auditRepo.log(tx, {
        actorId: user.id,
        action: "schedule.assign",
        resourceType: "schedule",
        resourceId: created.id,
        metadata: {
          employeeId: parsed.data.employeeId,
          effectiveFrom: parsed.data.effectiveFrom,
        },
      });
      return created;
    });
    if (result === "NOT_FOUND")
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Not found",
          detail: "Employee not found",
          code: "NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    if (result === "OVERLAP")
      return c.json(
        createProblemDetails({
          status: 409,
          title: "Conflict",
          detail:
            "A new schedule must start after the start of the employee's latest schedule and outside any closed one",
          code: "SCHEDULE_OVERLAP",
        }),
        409,
        { "Content-Type": "application/problem+json" },
      );
    if (result === "PERIOD_CLOSED")
      return c.json(
        createProblemDetails({
          status: 409,
          title: "Conflict",
          detail:
            "The schedule would start in a month already closed for this employee; reopen it first",
          code: "SCHEDULE_PERIOD_CLOSED",
        }),
        409,
        { "Content-Type": "application/problem+json" },
      );
    return c.json(
      { id: result.id, previousEffectiveTo: result.previousEffectiveTo },
      201,
    );
  });

  return router;
}
