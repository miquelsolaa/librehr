import {
  dateInZone,
  type EmploymentPeriod,
  type InspectionExportEmployee,
} from "@librehr/core";
import {
  TimeCorrectionRepository,
  type TenantTx,
  type TimeEventRow,
} from "@librehr/db";
import { verifyEmployeeChain } from "./chain.js";
import { buildTimesheet } from "./timesheet.js";
import type { ZoneResolver } from "./zone-resolver.js";

const correctionRepo = new TimeCorrectionRepository();

/**
 * Local dates within the period touched by a TIM-003 correction: the day of
 * the corrected time and the day of the record it replaces, both in
 * `timeZone` (the employee's). A correction is an event that references
 * another, a punch entered by hand (source `manual`, which approved
 * corrections use), or one an approved correction request created
 * (`createdByCorrection`), so a punch added after the fact to fill a gap
 * marks its day too.
 */
export function correctedDates(
  events: readonly TimeEventRow[],
  timeZone: string,
  startDate: string,
  endDate: string,
  createdByCorrection: ReadonlySet<string> = new Set(),
): string[] {
  const byId = new Map(events.map((e) => [e.id, e]));
  const dates = new Set<string>();
  for (const event of events) {
    const isCorrection =
      event.refEventId !== null ||
      event.source === "manual" ||
      createdByCorrection.has(event.id);
    if (!isCorrection) continue;
    const touched = [
      event,
      event.refEventId ? byId.get(event.refEventId) : undefined,
    ];
    for (const item of touched) {
      if (!item) continue;
      const date = dateInZone(item.occurredAt, timeZone);
      if (date >= startDate && date <= endDate) dates.add(date);
    }
  }
  return [...dates].sort();
}

export interface ExportSubject {
  id: string;
  locationId: string | null;
  firstName: string;
  lastName: string;
}

/** Display name of an employee in the export (and its employee picker). */
export function exportEmployeeName(
  subject: Pick<ExportSubject, "firstName" | "lastName">,
): string {
  return `${subject.firstName} ${subject.lastName}`;
}

export interface CollectedEmployee {
  input: InspectionExportEmployee;
  totalWorkedMinutes: number | null;
  totalOvertimeMinutes: number | null;
}

/**
 * Everything the export needs about one employee, in that employee's
 * business zone (location, else organization) whatever the export scope:
 * the period timesheet (`days: null` without a configured schedule on an
 * employed day), the corrected dates and the chain status. Days outside
 * `employmentPeriods` (null: unknown, employed every day) expect nothing
 * and need no schedule, so an employee with no employed day in the period
 * is exported with every day flagged, never as absent. `restHours` is the
 * working-time policy's minimum rest (TIM-005), read once per export.
 *
 * Cost per employee: one bounded events query (the period plus a day on each
 * side, and the corrections linked to those events), one query for the
 * events approved correction requests created, one schedules query,
 * and one paged pass over the chain that verifies every stored row once.
 */
export async function collectExportEmployee(
  tx: TenantTx,
  zones: ZoneResolver,
  subject: ExportSubject,
  period: { startDate: string; endDate: string },
  employmentPeriods: readonly EmploymentPeriod[] | null,
  timeChainKey: string,
  restHours: number,
): Promise<CollectedEmployee> {
  const timeZone = await zones(subject.locationId);
  const chainStatus = await verifyEmployeeChain(tx, timeChainKey, subject.id);
  const { timesheet, events } = await buildTimesheet(
    tx,
    {
      employeeId: subject.id,
      locationId: subject.locationId,
      startDate: period.startDate,
      endDate: period.endDate,
      timeZone,
      employmentPeriods,
      defaultMinimumDailyRestHours: restHours,
    },
    zones,
  );
  const createdByCorrection = await correctionRepo.listCreatedEventIds(
    tx,
    events.map((event) => event.id),
  );
  return {
    input: {
      employeeId: subject.id,
      name: exportEmployeeName(subject),
      timeZone,
      days: timesheet.ok ? timesheet.days : null,
      correctedDates: correctedDates(
        events,
        timeZone,
        period.startDate,
        period.endDate,
        createdByCorrection,
      ),
      chainStatus,
      employmentPeriods,
    },
    totalWorkedMinutes: timesheet.ok
      ? timesheet.summary.totalWorkedMinutes
      : null,
    totalOvertimeMinutes: timesheet.ok
      ? timesheet.summary.totalOvertimeMinutes
      : null,
  };
}
