import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  ClockRequestSchema,
  TimesheetQuerySchema,
  CreateTimeBankEntrySchema,
  TimeBankQuerySchema,
} from "@librehr/contracts";
import { calculateTimeBankBalance, isWithinClockWindow } from "@librehr/core";
import {
  withTenant,
  TimeRepository,
  TimeBankRepository,
  EmployeeRepository,
  AuditRepository,
  type TimeChainSigner,
} from "@librehr/db";
import { requireAuth } from "../middleware/auth.js";
import { permissionScope } from "../policies/can.js";
import { ForbiddenError, TimeEventOutOfWindowError } from "../errors/index.js";
import { parseJsonBody, parseQuery } from "../lib/validate.js";
import { requireMatchingClockActor } from "../lib/clock-action-actor.js";
import { buildTimesheet } from "../lib/timesheet.js";
import { loadTimesheetClosure } from "../lib/timesheet-closure.js";
import type { TimeTrackingConfig } from "../lib/time-tracking-config.js";
import {
  canOnEmployee,
  requireEmployeeInScope,
  resolvePolicyContext,
} from "../policies/context.js";

export function createTimeRoutes(
  sql: Sql,
  options: { sign: TimeChainSigner; config: TimeTrackingConfig },
) {
  const router = new Hono();
  const timeRepo = new TimeRepository();
  const timeBankRepo = new TimeBankRepository();
  const employeeRepo = new EmployeeRepository();
  const auditRepo = new AuditRepository();

  // 1. GET /time/current-status - Current employee's clock state
  router.get("/time/current-status", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const emp = await employeeRepo.findByUserId(tx, user.id);
        if (!emp) return null;

        const latest = await timeRepo.getLatestEvent(tx, emp.id);
        if (!latest) {
          return { status: "clocked_out", lastEvent: null };
        }

        const lastEvent = {
          id: latest.id,
          employeeId: latest.employeeId,
          eventType: latest.eventType,
          occurredAt: latest.occurredAt.toISOString(),
          recordedAt: latest.recordedAt.toISOString(),
          source: latest.source,
          actorId: latest.actorId,
          refEventId: latest.refEventId,
          reason: latest.reason,
          prevHash: latest.prevHash,
          hash: latest.hash,
        };

        if (
          latest.eventType === "clock_in" ||
          latest.eventType === "break_end"
        ) {
          return { status: "clocked_in", lastEvent };
        }
        if (latest.eventType === "break_start") {
          return { status: "on_break", lastEvent };
        }
        return { status: "clocked_out", lastEvent };
      },
    );

    if (!result) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Employee profile not found",
        code: "EMPLOYEE_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(result);
  });

  // 2. POST /time/clock - Append clock event to the employee's hash chain
  router.post("/time/clock", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    // TIM-001 / TIM-008: only roles that keep their own time record may punch.
    // An auditor's event would put them back into the organization's exports.
    // Role check only: the self scope is enforced by resolving the employee
    // from user.id below, so a wider scope would grant nothing more here.
    if (
      !permissionScope(
        {
          userId: user.id,
          organizationId: user.organizationId,
          role: user.role,
        },
        "time.clock",
      )
    ) {
      throw new ForbiddenError({
        detail: "You do not have permission to record clock events",
      });
    }
    const clockData = await parseJsonBody(c, ClockRequestSchema);
    requireMatchingClockActor(user, clockData.expectedActor);

    const occurredAt = clockData.occurredAt
      ? new Date(clockData.occurredAt)
      : undefined;
    const tolerance = options.config.clockToleranceMs;
    const withinWindow =
      !occurredAt || isWithinClockWindow(occurredAt, new Date(), tolerance);

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const emp = await employeeRepo.findByUserId(tx, user.id);
        if (!emp) {
          if (!withinWindow) throw new TimeEventOutOfWindowError(tolerance);
          return { error: "NO_EMPLOYEE" as const };
        }

        const input = {
          organizationId: user.organizationId,
          employeeId: emp.id,
          eventType: clockData.eventType,
          // Set by the route, never by the client: only the kiosk route records "kiosk".
          source: "web" as const,
          actorId: user.id,
          reason: clockData.notes,
        };
        // A retry can recover a stored punch after the clock window closes.
        // An older punch with no stored match still needs a correction.
        if (occurredAt) {
          const recorded = await timeRepo.appendEventOnce(
            tx,
            options.sign,
            { ...input, occurredAt },
            withinWindow,
          );
          if (!recorded) throw new TimeEventOutOfWindowError(tolerance);
          return recorded;
        }
        return {
          event: await timeRepo.appendEvent(tx, options.sign, input),
          created: true,
        };
      },
    );

    if ("error" in result) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Employee profile required to clock",
        code: "EMPLOYEE_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    const { event: e } = result;
    return c.json(
      {
        id: e.id,
        employeeId: e.employeeId,
        eventType: e.eventType,
        occurredAt: e.occurredAt.toISOString(),
        recordedAt: e.recordedAt.toISOString(),
        source: e.source,
        actorId: e.actorId,
        refEventId: e.refEventId,
        reason: e.reason,
        prevHash: e.prevHash,
        hash: e.hash,
      },
      result.created ? 201 : 200,
    );
  });

  // 3. GET /time/timesheet - Calculated daily/weekly/monthly breakdown
  router.get("/time/timesheet", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const query = TimesheetQuerySchema.safeParse(c.req.query());

    if (!query.success) {
      const problem = createProblemDetails({
        status: 400,
        title: "Bad Request",
        detail: query.error.issues.map((e) => e.message).join(", "),
        code: "VALIDATION_ERROR",
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }

    const { startDate, endDate, employeeId: requestedEmpId } = query.data;

    const data = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        let employeeId = requestedEmpId;
        let locationId: string | null;
        if (!employeeId) {
          const currentEmp = await employeeRepo.findByUserId(tx, user.id);
          if (!currentEmp) return "NO_EMPLOYEE";
          employeeId = currentEmp.id;
          locationId = currentEmp.locationId;
        } else {
          // If viewing another employee's timesheet, check permission
          const emp = await employeeRepo.findById(tx, employeeId);
          if (!emp) return "NOT_FOUND";
          locationId = emp.locationId;
          if (emp.userId !== user.id) {
            const allowed = canOnEmployee(
              await resolvePolicyContext(c, tx),
              "time.record.read",
              emp,
            );
            if (!allowed) return "FORBIDDEN";
          }

          if (user.role === "auditor") {
            await auditRepo.log(tx, {
              actorId: user.id,
              action: "inspector.timesheet_access",
              resourceType: "timesheet",
              resourceId: employeeId,
              // actorId identifies the auditor; no email in audit metadata.
              metadata: {
                periodStart: startDate,
                periodEnd: endDate,
              },
            });
          }
        }

        const { timesheet, timeZone } = await buildTimesheet(c, tx, {
          employeeId,
          locationId,
          startDate,
          endDate,
        });
        if (!timesheet.ok) return "SCHEDULE_NOT_CONFIGURED" as const;
        const closure = await loadTimesheetClosure(tx, {
          employeeId,
          startDate,
          endDate,
          timeZone,
        });
        return closure ? { ...timesheet.summary, closure } : timesheet.summary;
      },
    );

    if (data === "SCHEDULE_NOT_CONFIGURED") {
      return c.json(
        createProblemDetails({
          status: 409,
          title: "Schedule not configured",
          detail:
            "Configure a schedule rule for every day in the requested period.",
          code: "SCHEDULE_NOT_CONFIGURED",
        }),
        409,
        { "Content-Type": "application/problem+json" },
      );
    }

    if (data === "NO_EMPLOYEE" || data === "NOT_FOUND") {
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

    if (data === "FORBIDDEN") {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to view this timesheet",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(data);
  });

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

  return router;
}
