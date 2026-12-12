// TIM-012 time bank routes: split from time.ts to keep files small.
import type { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  CreateTimeBankEntrySchema,
  TimeBankQuerySchema,
} from "@librehr/contracts";
import { calculateTimeBankBalance } from "@librehr/core";
import {
  withTenant,
  type AuditRepository,
  type EmployeeRepository,
  type TimeBankRepository,
} from "@librehr/db";
import { requireAuth } from "../middleware/auth.js";
import { permissionScope } from "../policies/can.js";
import { parseQuery } from "../lib/validate.js";
import {
  canOnEmployee,
  requireEmployeeInScope,
  resolvePolicyContext,
} from "../policies/context.js";

export interface TimeBankRouteDeps {
  sql: Sql;
  timeBankRepo: TimeBankRepository;
  employeeRepo: EmployeeRepository;
  auditRepo: AuditRepository;
}

export function registerTimeBankRoutes(router: Hono, deps: TimeBankRouteDeps) {
  const { sql, timeBankRepo, employeeRepo, auditRepo } = deps;
  // TIM-012: GET /time/time-bank - Get employee time bank summary and history
  router.get("/time/time-bank", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { employeeId: requestedEmpId } = parseQuery(c, TimeBankQuerySchema);

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        let employeeId = requestedEmpId;
        if (!employeeId) {
          const current = await employeeRepo.findByUserId(tx, user.id);
          if (!current) return "NO_EMPLOYEE";
          employeeId = current.id;
        }

        const emp = await employeeRepo.findById(tx, employeeId);
        if (!emp) return "NOT_FOUND";

        // Check permission: employee can see self, manager can see reports, admin can see all
        if (emp.userId !== user.id) {
          const allowed = canOnEmployee(
            await resolvePolicyContext(c, tx),
            "time.record.read",
            emp,
          );
          if (!allowed) return "FORBIDDEN";
        }

        const records = await timeBankRepo.getTimeBankRecords(tx, employeeId);
        const summary = calculateTimeBankBalance(
          records.map((r) => ({
            type: r.type as
              | "overtime_accrual"
              | "compensatory_rest_taken"
              | "manual_adjustment"
              | "expired",
            minutes: r.minutes,
            referenceDate: r.referenceDate,
          })),
        );

        return {
          ...summary,
          records: records.map((r) => ({
            ...r,
            createdAt: r.createdAt.toISOString(),
          })),
        };
      },
    );

    if (result === "NO_EMPLOYEE" || result === "NOT_FOUND") {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Employee not found",
        code: "EMPLOYEE_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    if (result === "FORBIDDEN") {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to view this time bank",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(result);
  });

  // TIM-012: POST /time/time-bank/entries - Record overtime accrual or compensatory rest
  router.post("/time/time-bank/entries", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const body = await c.req.json().catch(() => null);
    const parse = CreateTimeBankEntrySchema.safeParse(body);

    if (!parse.success) {
      const problem = createProblemDetails({
        status: 400,
        title: "Validation Error",
        detail: parse.error.issues.map((e) => e.message).join(", "),
        code: "VALIDATION_ERROR",
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }

    // Role check up front; the per-employee scope check happens below.
    if (
      !permissionScope(
        {
          userId: user.id,
          organizationId: user.organizationId,
          role: user.role,
        },
        "time.record.correct",
      )
    ) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to record time bank entries",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // Managers may only credit their direct reports (never themselves).
        await requireEmployeeInScope(
          await resolvePolicyContext(c, tx),
          "time.record.correct",
          () => employeeRepo.findById(tx, parse.data.employeeId),
          "EMPLOYEE_NOT_FOUND",
        );

        const record = await timeBankRepo.createTimeBankRecord(tx, {
          employeeId: parse.data.employeeId,
          type: parse.data.type,
          minutes: parse.data.minutes,
          referenceDate: parse.data.referenceDate,
          notes: parse.data.notes,
          actorId: user.id,
        });

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "time.time_bank_entry",
          resourceType: "time_bank_record",
          resourceId: record.id,
          metadata: {
            employeeId: parse.data.employeeId,
            type: parse.data.type,
            minutes: parse.data.minutes,
          },
        });

        return {
          ...record,
          createdAt: record.createdAt.toISOString(),
        };
      },
    );

    return c.json(created, 201);
  });
}
