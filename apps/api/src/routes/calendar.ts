import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  CreateHolidayRequestSchema,
  ListHolidaysQuerySchema,
  SeedStatutoryHolidaysRequestSchema,
  TeamAbsencesQuerySchema,
} from "@librehr/contracts";
import {
  addDays,
  generateIcsCalendar,
  resolveLocationHolidays,
} from "@librehr/core";
import { withTenant, HolidayRepository, LeaveRepository } from "@librehr/db";
import { businessToday } from "../lib/business-date.js";
import { requireLocationInTenant } from "../lib/tenant-refs.js";
import {
  IdParamSchema,
  parseJsonBody,
  parseParams,
  parseQuery,
} from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { canSeeLeaveType } from "../policies/calendar-visibility.js";
import { can, permissionScope, roleContext } from "../policies/can.js";
import { ForbiddenError, ValidationError } from "../errors/index.js";

const canConfigureOrg = (user: AuthUser) =>
  can(
    { userId: user.id, organizationId: user.organizationId, role: user.role },
    "org.write",
  );

/** Longest team-absences window, in days after the start date. */
const MAX_ABSENCE_RANGE_DAYS = 366;

/**
 * The absence calendar shows names and absence dates of the whole
 * organization (leave types masked per viewer), so it is for roles that
 * read leave at some scope. The external auditor role holds none.
 */
function assertReadsAbsenceCalendar(user: AuthUser): void {
  if (!permissionScope(roleContext(user), "leave.request.read")) {
    throw new ForbiddenError({
      detail: "You do not have permission to view the absence calendar",
    });
  }
}

const invalidRange = () =>
  new ValidationError({
    code: "INVALID_DATE_RANGE",
    detail: `The date range must be valid and cover at most ${MAX_ABSENCE_RANGE_DAYS} days`,
    issues: [{ field: "endDate", message: "Out of range" }],
  });

/** Throws unless start..end is a real, ordered range within the cap. */
function assertAbsenceRange(startDate: string, endDate: string): void {
  let latest: string;
  try {
    // Temporal rejects impossible dates (2028-13-40); addDays is the check.
    latest = addDays(startDate, MAX_ABSENCE_RANGE_DAYS);
    addDays(endDate, 0);
  } catch {
    throw invalidRange();
  }
  if (endDate < startDate || endDate > latest) throw invalidRange();
}

export function createCalendarRoutes(sql: Sql) {
  const router = new Hono();
  const holidayRepo = new HolidayRepository();
  const leaveRepo = new LeaveRepository();

  // 1. GET /calendar/holidays - List holidays for a location and year
  router.get("/calendar/holidays", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const query = parseQuery(c, ListHolidaysQuerySchema);
    const locationId = query.locationId;

    const holidays = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // LEA-003: a read has no side effects. A foreign or unknown location
        // gets a 404, and a missing calendar reads as no holidays (the JOIN
        // returns nothing); calendars are only created by org.write paths.
        await requireLocationInTenant(tx, locationId);
        // The current year of the location's calendar, not of the server.
        const year =
          query.year ??
          Number((await businessToday(c, tx, locationId)).slice(0, 4));
        return holidayRepo.getHolidaysForLocation(tx, locationId, year);
      },
    );

    return c.json(
      holidays.map((h) => ({
        id: h.id,
        date: h.date,
        name: h.name,
        scope: h.scope,
      })),
    );
  });

  // 1b. POST /calendar/holidays - Add a holiday to a location's calendar (LEA-003)
  router.post("/calendar/holidays", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    // LEA-003: holiday calendars are organization settings (admin/HR).
    if (!canConfigureOrg(user)) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "Only administrators and HR can configure holidays",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const data = await parseJsonBody(c, CreateHolidayRequestSchema);
    const { locationId, date, name, scope } = data;
    const year = data.year ?? parseInt(date.slice(0, 4), 10);

    const holiday = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        await requireLocationInTenant(tx, locationId);
        const calendarId = await holidayRepo.ensureCalendarForLocation(
          tx,
          locationId,
          year,
        );
        return holidayRepo.createHoliday(tx, {
          calendarId,
          date,
          name,
          scope,
        });
      },
    );

    return c.json(
      {
        id: holiday.id,
        date: holiday.date,
        name: holiday.name,
        scope: holiday.scope,
      },
      201,
    );
  });

  // 1c. DELETE /calendar/holidays/:id - Remove a holiday (LEA-003)
  router.delete("/calendar/holidays/:id", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    // LEA-003: holiday calendars are organization settings (admin/HR).
    if (!canConfigureOrg(user)) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "Only administrators and HR can delete holidays",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const { id } = parseParams(c, IdParamSchema, {
      detail: "Holiday not found",
      code: "HOLIDAY_NOT_FOUND",
    });
    const success = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return holidayRepo.deleteHoliday(tx, id);
      },
    );

    if (!success) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Holiday not found",
        code: "HOLIDAY_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json({ success: true });
  });

  // 1d. POST /calendar/seed-statutory - Populate official 3-tier Spanish holidays (LEA-003)
  router.post("/calendar/seed-statutory", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    // LEA-003: holiday calendars are organization settings (admin/HR).
    if (!canConfigureOrg(user)) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "Only administrators and HR can seed statutory holidays",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const data = await parseJsonBody(c, SeedStatutoryHolidaysRequestSchema);
    const { locationId, year } = data;

    const holidays = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // A foreign or unknown location gets a 404 and no calendar is
        // seeded for it (it used to fall back to CT/Barcelona).
        const loc = await requireLocationInTenant(tx, locationId);
        const region = data.region ?? loc.region;
        const city = data.city ?? loc.city;

        const statutory = resolveLocationHolidays({
          year,
          region,
          city,
        });

        return holidayRepo.seedStatutoryHolidays(
          tx,
          locationId,
          year,
          statutory.map((h) => ({
            date: h.date,
            name: h.name,
            scope: h.scope,
          })),
        );
      },
    );

    return c.json(
      holidays.map((h) => ({
        id: h.id,
        date: h.date,
        name: h.name,
        scope: h.scope,
      })),
      201,
    );
  });

  // 2. GET /calendar/team-absences - Team calendar with GDPR Art. 9 privacy masking
  router.get("/calendar/team-absences", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    assertReadsAbsenceCalendar(user);
    const query = parseQuery(c, TeamAbsencesQuerySchema);
    const departmentId = query.departmentId;

    const absences = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const startDate = query.startDate ?? (await businessToday(c, tx));
        const endDate = query.endDate ?? addDays(startDate, 30);
        assertAbsenceRange(startDate, endDate);
        // ORG-007: filters also match memberships overlapping the absence,
        // so a person shows under every department or group they belong to.
        return leaveRepo.getTeamAbsences(tx, {
          startDate,
          endDate,
          departmentId,
          includeSecondary: true,
          groupId: query.groupId,
        });
      },
    );

    return c.json(
      absences.map((a) => ({
        requestId: a.requestId,
        employeeId: a.employeeId,
        employeeName: a.employeeName,
        departmentId: a.departmentId,
        departmentName: a.departmentName,
        startDate: a.startDate,
        endDate: a.endDate,
        halfDayStart: a.halfDayStart,
        halfDayEnd: a.halfDayEnd,
        leaveTypeCode: canSeeLeaveType(user, a) ? a.leaveTypeCode : "away",
        leaveTypeName: canSeeLeaveType(user, a) ? a.leaveTypeName : "Away",
        status: a.status,
      })),
    );
  });

  // 3. GET /calendar/feed.ics - iCalendar (RFC 5545) subscription feed (LEA-009)
  router.get("/calendar/feed.ics", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    assertReadsAbsenceCalendar(user);

    const icsContent = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const today = await businessToday(c, tx);
        const startDate = addDays(today, -30);
        const endDate = addDays(today, 90);
        const absences = await leaveRepo.getTeamAbsences(tx, {
          startDate,
          endDate,
        });

        const events = absences.map((a) => ({
          uid: `absence-${a.requestId}`,
          summary: `${a.employeeName} - ${canSeeLeaveType(user, a) ? a.leaveTypeName : "Away"}`,
          startDateStr: a.startDate,
          endDateStr: a.endDate,
        }));

        return generateIcsCalendar("LibreHR Calendar Feed", events);
      },
    );

    return new Response(icsContent, {
      status: 200,
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'attachment; filename="calendar_feed.ics"',
      },
    });
  });

  return router;
}
