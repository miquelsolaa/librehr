import { z } from "zod";
import {
  addDays,
  coveredByOvernightShift,
  localPeriodBounds,
  openAtDayEnd,
  overnightStillOpenAtDayEnd,
  shiftRunsPastMidnight,
  type ScheduledShift,
  type TimeEvent,
} from "@librehr/core";
import {
  withTenant,
  NotificationRepository,
  OrganizationRepository,
  ShiftRepository,
  TimeRepository,
  type OnceNotificationCategory,
  type Sql,
  type TimeEventRow,
} from "@librehr/db";
import { missingClockOutNotification } from "@librehr/emails";
import { isoDate, parsePayload } from "../lib/payload.js";

export const TimeCloseDayPayloadSchema = z.object({
  organizationId: z.guid(),
  closeDate: z.string().regex(isoDate),
});

export type TimeCloseDayPayload = z.input<typeof TimeCloseDayPayloadSchema>;

export const timeCloseDaySingletonKey = (
  p: z.output<typeof TimeCloseDayPayloadSchema>,
) => `${p.organizationId}:${p.closeDate}`;

export const MISSING_CLOCK_OUT_CATEGORY: OnceNotificationCategory =
  "time_missing_clock_out";

export interface TimeCloseDayDeps {
  sql: Sql;
  logger: { info(obj: object): void; error(obj: object): void };
}

export interface TimeCloseDayReport {
  organizationId: string;
  closeDate: string;
  /**
   * Employees with a user and an event on the day, plus the previous day's
   * overnight-shift workers (checked even without an event that day).
   */
  employeesChecked: number;
  /** Employees left clocked in or on a break at the end of the day. */
  open: number;
  /**
   * Employees still clocked in at midnight because their rostered shift for
   * the day runs past it; not reminded and not counted in `open`.
   */
  overnight: number;
  notified: number;
  /** Employees whose events could not be read or folded (logged by id). */
  failed: number;
}

function toTimeEvent(row: TimeEventRow): TimeEvent {
  return {
    id: row.id,
    organizationId: row.organizationId,
    employeeId: row.employeeId,
    eventType: row.eventType as TimeEvent["eventType"],
    occurredAt: row.occurredAt.toISOString(),
    recordedAt: row.recordedAt.toISOString(),
    seq: row.seq,
    source: row.source as TimeEvent["source"],
    actorId: row.actorId,
    ...(row.refEventId ? { refEventId: row.refEventId } : {}),
    prevHash: row.prevHash,
    hash: row.hash,
  };
}

interface DayEmployee {
  employeeId: string;
  userId: string;
  timeZone: string;
}

/** Employees whose events are read with one query (TIM-003). */
export const CLOSE_DAY_EVENT_BATCH = 200;

/** Employees grouped by business zone, in batches of the size above. */
function batchesByZone(
  employees: readonly DayEmployee[],
): [timeZone: string, batch: DayEmployee[]][] {
  const byZone = new Map<string, DayEmployee[]>();
  for (const employee of employees) {
    const zone = byZone.get(employee.timeZone);
    if (zone) zone.push(employee);
    else byZone.set(employee.timeZone, [employee]);
  }
  const batches: [string, DayEmployee[]][] = [];
  for (const [timeZone, zone] of byZone) {
    for (let i = 0; i < zone.length; i += CLOSE_DAY_EVENT_BATCH) {
      batches.push([timeZone, zone.slice(i, i + CLOSE_DAY_EVENT_BATCH)]);
    }
  }
  return batches;
}

/** Employee id -> the shift rostered for one date. */
function rosterOf(
  rows: readonly {
    employeeId: string;
    shiftType: string;
    startTime: string;
    endTime: string;
  }[],
): Map<string, ScheduledShift> {
  return new Map(
    rows.map((s) => [
      s.employeeId,
      { type: s.shiftType, startTime: s.startTime, endTime: s.endTime },
    ]),
  );
}

/**
 * TIM-003: after a local day ends, reminds every employee whose events left
 * them clocked in or on a break that day, so they can request a correction.
 *
 * The day is the employee's business day (location zone, else organization
 * zone). Events from the day before are read too, so a session opened the
 * day before is known; later events are not needed (`openAtDayEnd`).
 * Employees without a user account have no inbox and are skipped.
 *
 * Night shifts: a session opened on the day (from the shift's end time on)
 * and still open at midnight is not reminded when the employee's rostered
 * shift for the day (shift assignment and template) runs past midnight
 * (`coveredByOvernightShift`). The next day's run lists that employee even
 * without an event that day and reminds them if the session is still open at
 * its end (`overnightStillOpenAtDayEnd`). Without a roster entry the session
 * is reported, since events alone cannot tell a night shift from a forgotten
 * clock-out.
 *
 * Notifications are stored as rendered text (like the API's), in the
 * organization's default locale (falling back to ca): users have no stored
 * locale. The copy comes from the i18n catalogs via `@librehr/emails`.
 *
 * Never writes `time_events`; the only write is the notification, created at
 * most once per employee and day (a unique index on its category and link,
 * migration 0032), so a re-run is a no-op. Deduplicated at enqueue time by
 * `timeCloseDaySingletonKey`. Logs and output carry ids and counts only.
 */
export async function handleTimeCloseDay(
  job: { id: string; data: unknown },
  deps: TimeCloseDayDeps,
): Promise<TimeCloseDayReport> {
  const data = parsePayload(
    "time.close-day",
    TimeCloseDayPayloadSchema,
    job.data,
  );
  const tenant = { organizationId: data.organizationId };
  const timeRepo = new TimeRepository();
  const notificationRepo = new NotificationRepository();
  const orgRepo = new OrganizationRepository();
  const shiftRepo = new ShiftRepository();

  const { locale, employees, shiftToday, shiftYesterday } = await withTenant(
    deps.sql,
    tenant,
    async (tx) => {
      const shiftToday = rosterOf(
        await shiftRepo.listScheduledShiftsOnDate(tx, data.closeDate),
      );
      const shiftYesterday = rosterOf(
        await shiftRepo.listScheduledShiftsOnDate(
          tx,
          addDays(data.closeDate, -1),
        ),
      );
      // Yesterday's night workers may have no event today at all; list them
      // so a shift that was never clocked out is still caught.
      const overnightYesterday = [...shiftYesterday]
        .filter(([, shift]) => shiftRunsPastMidnight(shift))
        .map(([employeeId]) => employeeId);
      return {
        locale: (await orgRepo.findById(tx, data.organizationId))
          ?.defaultLocale,
        employees: await timeRepo.listUsersWithEventsOnLocalDay(
          tx,
          data.closeDate,
          overnightYesterday,
        ),
        shiftToday,
        shiftYesterday,
      };
    },
  );
  const text = missingClockOutNotification(locale, data.closeDate);
  // The correction link (and the idempotency key) is the run's date, also for
  // a session that started the day before.
  const link = `/time/corrections?date=${data.closeDate}`;

  let open = 0;
  let overnight = 0;
  let notified = 0;
  let failed = 0;
  const fail = (employeeId: string, err: unknown) => {
    // One malformed chain must not starve the rest of the organization.
    failed++;
    deps.logger.error({
      msg: "time close-day skipped an employee",
      requirement: "TIM-003",
      jobId: job.id,
      organizationId: data.organizationId,
      employeeId,
      error: err instanceof Error ? err.name : "unknown",
    });
  };

  /** Folds one employee's events and, when left open, writes the reminder. */
  const settle = async (employee: DayEmployee, rows: TimeEventRow[]) => {
    const events = rows.map(toTimeEvent);
    const left =
      openAtDayEnd(events, data.closeDate, employee.timeZone) ??
      overnightStillOpenAtDayEnd(
        events,
        data.closeDate,
        employee.timeZone,
        shiftYesterday.get(employee.employeeId) ?? null,
      );
    if (!left) return;
    if (
      coveredByOvernightShift(
        left,
        data.closeDate,
        employee.timeZone,
        shiftToday.get(employee.employeeId) ?? null,
      )
    ) {
      overnight++;
      return;
    }
    // The only write, and only for the few employees left open: its own
    // transaction, so one failure does not undo another's reminder.
    const created = await withTenant(deps.sql, tenant, (tx) =>
      notificationRepo.createOnce(tx, {
        userId: employee.userId,
        title: text.title,
        body: text.body,
        category: MISSING_CLOCK_OUT_CATEGORY,
        link,
      }),
    );
    open++;
    if (created) notified++;
  };

  /** One events query for a group of employees sharing a window. */
  const readEvents = async (
    group: readonly DayEmployee[],
    timeZone: string,
  ): Promise<Map<string, TimeEventRow[]>> => {
    const window = localPeriodBounds(
      addDays(data.closeDate, -1),
      data.closeDate,
      timeZone,
    );
    const rows = await withTenant(deps.sql, tenant, (tx) =>
      timeRepo.getEventsForPeriod(
        tx,
        group.map((e) => e.employeeId),
        window.start,
        window.end,
      ),
    );
    // Rows arrive ordered; grouping keeps each employee's own order.
    const byEmployee = new Map<string, TimeEventRow[]>();
    for (const row of rows) {
      const list = byEmployee.get(row.employeeId);
      if (list) list.push(row);
      else byEmployee.set(row.employeeId, [row]);
    }
    return byEmployee;
  };

  // The window is the local day in the employee's business zone, so events
  // are read per zone, in batches, instead of once per employee.
  for (const [timeZone, group] of batchesByZone(employees)) {
    let events: Map<string, TimeEventRow[]>;
    try {
      events = await readEvents(group, timeZone);
    } catch {
      // The batch could not be read: go employee by employee, so that only
      // the ones that really fail are skipped (and logged by id).
      for (const employee of group) {
        try {
          const own = await readEvents([employee], timeZone);
          await settle(employee, own.get(employee.employeeId) ?? []);
        } catch (err) {
          fail(employee.employeeId, err);
        }
      }
      continue;
    }
    for (const employee of group) {
      try {
        await settle(employee, events.get(employee.employeeId) ?? []);
      } catch (err) {
        fail(employee.employeeId, err);
      }
    }
  }

  const report: TimeCloseDayReport = {
    organizationId: data.organizationId,
    closeDate: data.closeDate,
    employeesChecked: employees.length,
    open,
    overnight,
    notified,
    failed,
  };
  deps.logger.info({
    msg: "time close-day finished",
    requirement: "TIM-003",
    jobId: job.id,
    ...report,
  });
  return report;
}
