import { legacyRouteError } from "../lib/legacy-route-error.js";
import { AppError } from "../errors/index.js";
import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  createProblemDetails,
  ClockRequestSchema,
  TimesheetQuerySchema,
} from "@librehr/contracts";
import { isWithinClockWindow } from "@librehr/core";
import {
  TimeRepository,
  TimeBankRepository,
  EmployeeRepository,
  AuditRepository,
  type TimeChainSigner,
} from "@librehr/db";
import { requireAuth } from "../middleware/auth.js";
import { registerTimeBankRoutes } from "./time-bank-routes.js";
import { permissionScope } from "../policies/can.js";
import { ForbiddenError, TimeEventOutOfWindowError } from "../errors/index.js";
import { parseJsonBody } from "../lib/validate.js";
import { requireMatchingClockActor } from "../lib/clock-action-actor.js";
import { buildTimesheet } from "../lib/timesheet.js";
import { assertClockTransition, loadClockState } from "../lib/clock-state.js";
import { loadTimesheetClosure } from "../lib/timesheet-closure.js";
import type { TimeTrackingConfig } from "../lib/time-tracking-config.js";
import { canOnEmployee, resolvePolicyContext } from "../policies/context.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { queueTimeClocked } from "../lib/webhook-outbox.js";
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
    const user = c.get("user");

    const result = await withUserTenant(sql, user, async (tx) => {
      const emp = await employeeRepo.findByUserId(tx, user.id);
      if (!emp) return null;

      // Corrections applied, so the actions offered match what POST
      // /time/clock accepts (TIM-001, TIM-003).
      const { status, lastEvent: latest } = await loadClockState(tx, emp.id);
      if (!latest) return { status, lastEvent: null };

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

      return { status, lastEvent };
    });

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
    const user = c.get("user");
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

    const result = await withUserTenant(sql, user, async (tx) => {
      const emp = await employeeRepo.findByUserId(tx, user.id);
      if (!emp) {
        if (!withinWindow) throw new TimeEventOutOfWindowError(tolerance);
        throw new AppError({
          status: 404,
          title: "Not Found",
          detail: "Employee profile required to clock",
          code: "EMPLOYEE_NOT_FOUND",
          includeRequestContext: false,
        });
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
      // TIM-001: a punch must be valid for the current status (no second
      // clock-in, no break outside work), checked under the chain lock.
      await timeRepo.lockEmployeeChain(tx, user.organizationId, emp.id);
      const checkTransition = () =>
        assertClockTransition(tx, emp.id, clockData.eventType);
      // A retry can recover a stored punch after the clock window closes.
      // An older punch with no stored match still needs a correction.
      if (occurredAt) {
        const recorded = await timeRepo.appendEventOnce(
          tx,
          options.sign,
          { ...input, occurredAt },
          withinWindow,
          checkTransition,
        );
        if (!recorded) throw new TimeEventOutOfWindowError(tolerance);
        if (recorded.created) await queueTimeClocked(tx, recorded.event);
        return recorded;
      }
      await checkTransition();
      const event = await timeRepo.appendEvent(tx, options.sign, input);
      await queueTimeClocked(tx, event);
      return { event, created: true };
    });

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
    const user = c.get("user");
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

    const data = await withUserTenant(sql, user, async (tx) => {
      let employeeId = requestedEmpId;
      let locationId: string | null;
      if (!employeeId) {
        const currentEmp = await employeeRepo.findByUserId(tx, user.id);
        if (!currentEmp)
          throw legacyRouteError(
            404,
            "Not Found",
            "EMPLOYEE_NOT_FOUND",
            "Employee not found",
          );
        employeeId = currentEmp.id;
        locationId = currentEmp.locationId;
      } else {
        // If viewing another employee's timesheet, check permission
        const emp = await employeeRepo.findById(tx, employeeId);
        if (!emp)
          throw legacyRouteError(
            404,
            "Not Found",
            "EMPLOYEE_NOT_FOUND",
            "Employee not found",
          );
        locationId = emp.locationId;
        if (emp.userId !== user.id) {
          const allowed = canOnEmployee(
            await resolvePolicyContext(c, tx),
            "time.record.read",
            emp,
          );
          if (!allowed)
            throw legacyRouteError(
              403,
              "Forbidden",
              "FORBIDDEN",
              "You do not have permission to view this timesheet",
            );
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
      if (!timesheet.ok)
        return legacyRouteError(
          409,
          "Schedule not configured",
          "SCHEDULE_NOT_CONFIGURED",
          "Configure a schedule rule for every day in the requested period.",
        );
      const closure = await loadTimesheetClosure(tx, {
        employeeId,
        startDate,
        endDate,
        timeZone,
      });
      return closure ? { ...timesheet.summary, closure } : timesheet.summary;
    });

    // The auditor-access entry above must commit even when no schedule exists.
    if (data instanceof AppError) throw data;
    return c.json(data);
  });

  registerTimeBankRoutes(router, {
    sql,
    timeBankRepo,
    employeeRepo,
    auditRepo,
  });

  return router;
}
