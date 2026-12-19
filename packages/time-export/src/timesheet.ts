import {
  addDays,
  buildLocalPeriodTimesheet,
  foldSessionsWithUnmatched,
  localPeriodBounds,
  type FoldedSessions,
  type EmploymentPeriod,
  type LocalPeriodTimesheetResult,
} from "@librehr/core";
import {
  ScheduleRepository,
  TimeRepository,
  type ScheduleSpanRow,
  type TenantTx,
  type TimeEventRow,
} from "@librehr/db";
import { loadDaysOff } from "./days-off.js";
import { loadWorkingTimePolicy } from "./working-time-policy.js";
import { createZoneResolver, type ZoneResolver } from "./zone-resolver.js";

const timeRepo = new TimeRepository();
const scheduleRepo = new ScheduleRepository();

/** Folds stored time events into work sessions (corrections applied). */
export function foldRecordedEvents(events: readonly TimeEventRow[]) {
  return foldRecordedEventsWithUnmatched(events).sessions;
}

/** {@link foldRecordedEvents}, with the clock-outs that closed no session. */
function foldRecordedEventsWithUnmatched(
  events: readonly TimeEventRow[],
): FoldedSessions {
  return foldSessionsWithUnmatched(
    events.map((event) => ({
      id: event.id,
      organizationId: event.organizationId,
      employeeId: event.employeeId,
      eventType: event.eventType as
        "clock_in" | "clock_out" | "break_start" | "break_end" | "correction",
      occurredAt: event.occurredAt.toISOString(),
      recordedAt: event.recordedAt.toISOString(),
      seq: event.seq,
      source: event.source as "web" | "mobile" | "kiosk" | "manual" | "import",
      actorId: event.actorId,
      ...(event.refEventId ? { refEventId: event.refEventId } : {}),
      hash: event.hash,
      prevHash: event.prevHash,
    })),
  );
}

export interface TimesheetArgs {
  employeeId: string;
  locationId: string | null;
  startDate: string;
  endDate: string;
  /**
   * Zone whose midnights bound each day. Defaults to the employee's business
   * zone (location, else organization).
   */
  timeZone?: string | undefined;
  /**
   * TIM-006: when the employee was employed. Days outside expect nothing and
   * need no schedule. Omitted or null: employed every day.
   */
  employmentPeriods?: readonly EmploymentPeriod[] | null | undefined;
  /**
   * TIM-005 rest required before a workday no schedule covers: the
   * organization policy's. Omitted: read from the policy (pass it when
   * building many timesheets in one transaction).
   */
  defaultMinimumDailyRestHours?: number | undefined;
}

export interface LoadedTimesheet {
  timesheet: LocalPeriodTimesheetResult;
  /**
   * The employee's events from the local day before the period to the local
   * day after it, plus the corrections linked to them (TIM-003), ordered by
   * `occurred_at`.
   */
  events: TimeEventRow[];
  timeZone: string;
}

/**
 * Local days loaded on each side of the period, so a session that crosses
 * the period's first or last midnight (a night shift) is folded whole.
 */
const EDGE_DAYS = 1;

/**
 * TIM-004/TIM-005: one events query, one schedule query, the days off
 * (location holidays, approved leave) for the whole period, and the
 * working-time policy unless `args` carries its rest; core splits work
 * into local days (local midnight to local
 * midnight, so 23 or 25 hours across DST) and resolves each day's schedule.
 * The events are returned too, so callers that also need them (exports) do
 * not query them twice.
 *
 * Only the period and {@link EDGE_DAYS} around it are read, never the whole
 * history; a session longer than that across an edge is folded from the
 * events inside the window only. `zones` resolves the default zone (pass a
 * shared resolver to reuse its cache).
 */
export async function buildTimesheet(
  tx: TenantTx,
  args: TimesheetArgs,
  zones: ZoneResolver = createZoneResolver(tx),
): Promise<LoadedTimesheet> {
  const timeZone = args.timeZone ?? (await zones(args.locationId));
  const window = eventWindow(args.startDate, args.endDate, timeZone);
  const events = await timeRepo.getEventsForPeriod(
    tx,
    args.employeeId,
    window.start,
    window.end,
  );
  const schedules = await scheduleRepo.getScheduleSpansForEmployee(
    tx,
    args.employeeId,
    args.startDate,
    args.endDate,
  );
  const daysOff = await loadDaysOff(tx, [args], args);
  const defaultMinimumDailyRestHours =
    args.defaultMinimumDailyRestHours ??
    (await loadWorkingTimePolicy(tx)).minimumDailyRestHours;
  const timesheet = computeTimesheet(
    { ...args, defaultMinimumDailyRestHours },
    timeZone,
    events,
    schedules,
    daysOff.get(args.employeeId),
  );
  return { timesheet, events, timeZone };
}

function eventWindow(startDate: string, endDate: string, timeZone: string) {
  return localPeriodBounds(
    addDays(startDate, -EDGE_DAYS),
    addDays(endDate, EDGE_DAYS),
    timeZone,
  );
}

function computeTimesheet(
  args: Pick<
    TimesheetArgs,
    | "startDate"
    | "endDate"
    | "employmentPeriods"
    | "defaultMinimumDailyRestHours"
  >,
  timeZone: string,
  events: readonly TimeEventRow[],
  schedules: readonly ScheduleSpanRow[],
  daysOff: ReadonlyMap<string, number> | undefined,
): LocalPeriodTimesheetResult {
  const folded = foldRecordedEventsWithUnmatched(events);
  return buildLocalPeriodTimesheet({
    startDate: args.startDate,
    endDate: args.endDate,
    timeZone,
    sessions: folded.sessions,
    unmatchedClockOuts: folded.unmatchedClockOuts,
    schedules,
    employmentPeriods: args.employmentPeriods,
    daysOff,
    defaultMinimumDailyRestHours: args.defaultMinimumDailyRestHours,
  });
}

/** Load one batch of monthly timesheets without querying separately for each employee. */
export async function buildPeriodTimesheets(
  tx: TenantTx,
  employees: readonly Pick<
    TimesheetArgs,
    "employeeId" | "locationId" | "employmentPeriods"
  >[],
  period: Pick<TimesheetArgs, "startDate" | "endDate">,
  zones: ZoneResolver,
): Promise<Map<string, LocalPeriodTimesheetResult>> {
  const membersByZone = new Map<string, (typeof employees)[number][]>();
  for (const employee of employees) {
    const zone = await zones(employee.locationId);
    const group = membersByZone.get(zone) ?? [];
    group.push(employee);
    membersByZone.set(zone, group);
  }

  const schedules = await scheduleRepo.getScheduleSpansForEmployees(
    tx,
    employees.map((employee) => employee.employeeId),
    period.startDate,
    period.endDate,
  );
  const daysOff = await loadDaysOff(tx, employees, period);
  const { minimumDailyRestHours } = await loadWorkingTimePolicy(tx);
  const results = new Map<string, LocalPeriodTimesheetResult>();
  for (const [zone, group] of membersByZone) {
    const window = eventWindow(period.startDate, period.endDate, zone);
    const events = await timeRepo.getEventsForPeriod(
      tx,
      group.map((employee) => employee.employeeId),
      window.start,
      window.end,
    );
    const eventsByEmployee = new Map<string, TimeEventRow[]>();
    for (const event of events) {
      const own = eventsByEmployee.get(event.employeeId) ?? [];
      own.push(event);
      eventsByEmployee.set(event.employeeId, own);
    }
    for (const { employeeId, employmentPeriods } of group) {
      results.set(
        employeeId,
        computeTimesheet(
          {
            ...period,
            employmentPeriods,
            defaultMinimumDailyRestHours: minimumDailyRestHours,
          },
          zone,
          eventsByEmployee.get(employeeId) ?? [],
          schedules.get(employeeId) ?? [],
          daysOff.get(employeeId),
        ),
      );
    }
  }
  return results;
}
