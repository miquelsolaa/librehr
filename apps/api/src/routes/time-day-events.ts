import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  DayTimeEventsQuerySchema,
  type DayTimeEventsResponse,
} from "@librehr/contracts";
import { localPeriodBounds, resolveCorrections } from "@librehr/core";
import { EmployeeRepository, TimeRepository } from "@librehr/db";
import { requireAuth } from "../middleware/auth.js";
import { permissionScope, roleContext } from "../policies/can.js";
import { ForbiddenError, NotFoundError } from "../errors/index.js";
import { parseQuery } from "../lib/validate.js";
import { resolveBusinessTimeZone } from "../lib/business-date.js";
import { toCoreTimeEvent } from "../lib/clock-state.js";
import { withUserTenant } from "../lib/with-user-tenant.js";

type DayEventType = DayTimeEventsResponse["events"][number]["eventType"];
type DaySource = DayTimeEventsResponse["events"][number]["source"];

/**
 * TIM-003: the caller's own effective punches on one local day, so the
 * correction form can reference the punch it replaces. Self only: the
 * employee is resolved from the session, never from the request, and roles
 * without an own time record (auditors, kiosk devices) are refused.
 */
export function createTimeDayEventRoutes(sql: Sql) {
  const router = new Hono();
  const employeeRepo = new EmployeeRepository();
  const timeRepo = new TimeRepository();

  router.get("/time/events", requireAuth, async (c) => {
    const user = c.get("user");
    if (!permissionScope(roleContext(user), "time.clock")) {
      throw new ForbiddenError({
        detail: "You do not have an own time record",
      });
    }
    const { date } = parseQuery(c, DayTimeEventsQuerySchema);

    const body = await withUserTenant(sql, user, async (tx) => {
      const emp = await employeeRepo.findByUserId(tx, user.id);
      if (!emp) {
        throw new NotFoundError({
          code: "EMPLOYEE_NOT_FOUND",
          detail: "Employee profile required",
        });
      }
      const timeZone = await resolveBusinessTimeZone(c, tx, emp.locationId);
      const { start, end } = localPeriodBounds(date, date, timeZone);
      const rows = await timeRepo.getEventsForPeriod(tx, emp.id, start, end);
      const from = Date.parse(start);
      const to = Date.parse(end);
      const events = resolveCorrections(rows.map(toCoreTimeEvent))
        .filter((event) => {
          const at = Date.parse(event.occurredAt);
          return at >= from && at < to && event.eventType !== "correction";
        })
        .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
        .map((event) => ({
          id: event.id,
          eventType: event.eventType as DayEventType,
          occurredAt: new Date(event.occurredAt).toISOString(),
          source: event.source as DaySource,
          corrected: event.refEventId !== undefined,
        }));
      const response: DayTimeEventsResponse = { date, timeZone, events };
      return response;
    });

    return c.json(body);
  });

  return router;
}
