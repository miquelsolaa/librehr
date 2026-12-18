// TIM-005: working-time warnings for a roster change (assignment, roster
// generation, swap approval). Warnings never block the change.
import type { Context } from "hono";
import { ROSTER_WARNINGS_MAX, type RosterWarning } from "@librehr/contracts";
import {
  addDays,
  findWorkingTimeWarnings,
  type RosteredShift,
  type WorkingTimePolicy,
  type WorkingTimeWarning,
  workingTimeContextDates,
} from "@librehr/core";
import {
  WorkingTimeRepository,
  type RestRequirementRow,
  type TenantTx,
} from "@librehr/db";
import { resolveBusinessTimeZone } from "./business-date.js";
import { loadWorkingTimePolicy } from "./working-time-policy.js";

const workingTimeRepo = new WorkingTimeRepository();

export interface RosterChange {
  employeeId: string;
  date: string;
}

export interface RosterWarnings {
  warnings: RosterWarning[];
  warningCount: number;
}

function restRequiredOn(
  requirements: readonly RestRequirementRow[],
  employeeId: string,
  date: string,
  policy: WorkingTimePolicy,
): number {
  let assigned: RestRequirementRow | undefined;
  for (const row of requirements) {
    if (row.employeeId !== employeeId || row.effectiveFrom === null) continue;
    if (row.effectiveFrom > date) continue;
    if (row.effectiveTo !== null && row.effectiveTo < date) continue;
    if (!assigned || row.effectiveFrom > (assigned.effectiveFrom ?? "")) {
      assigned = row;
    }
  }
  const fallback = requirements.find((row) => row.employeeId === null);
  return (
    assigned?.minimumDailyRestHours ??
    fallback?.minimumDailyRestHours ??
    policy.minimumDailyRestHours
  );
}

function concerns(
  warning: WorkingTimeWarning,
  changed: ReadonlySet<string>,
): boolean {
  if (warning.kind === "maximum_weekly_hours") {
    return Array.from({ length: 7 }, (_, i) => addDays(warning.date, i)).some(
      (d) => changed.has(d),
    );
  }
  if (warning.kind === "maximum_annual_hours") {
    const year = warning.date.slice(0, 4);
    return [...changed].some((d) => d.startsWith(year));
  }
  if (warning.kind === "minimum_rest") {
    return changed.has(warning.date) || changed.has(warning.previousDate);
  }
  return changed.has(warning.date);
}

/**
 * Checks the rosters of the changed employees, after the change was written
 * in `tx`, against the organization's working-time policy, and returns the
 * warnings that involve a changed day. Rest comes from the schedule in force
 * on each shift's date (else the organization default schedule, else the
 * policy); times are resolved in the employee's location zone, else the
 * organization's. With annual averaging the changed days' whole calendar
 * years are read.
 */
export async function rosterWarnings(
  c: Context,
  tx: TenantTx,
  changes: readonly RosterChange[],
): Promise<RosterWarnings> {
  const policy = await loadWorkingTimePolicy(tx);
  const changedByEmployee = new Map<string, Set<string>>();
  const dates = new Set<string>();
  for (const { employeeId, date } of changes) {
    let changed = changedByEmployee.get(employeeId);
    if (!changed) {
      changed = new Set();
      changedByEmployee.set(employeeId, changed);
    }
    if (changed.has(date)) continue;
    changed.add(date);
    for (const d of workingTimeContextDates(
      date,
      policy.weeklyHoursAveraging,
    )) {
      dates.add(d);
    }
  }
  const employeeIds = [...changedByEmployee.keys()];
  const sortedDates = [...dates].sort();
  const first = sortedDates[0];
  const last = sortedDates.at(-1);
  if (!first || !last) return { warnings: [], warningCount: 0 };

  const shifts = await workingTimeRepo.listRosteredShifts(
    tx,
    employeeIds,
    sortedDates,
  );
  const requirements = await workingTimeRepo.listRestRequirements(
    tx,
    employeeIds,
    first,
    last,
  );

  const byEmployee = new Map<string, typeof shifts>();
  for (const row of shifts) {
    const list = byEmployee.get(row.employeeId) ?? [];
    list.push(row);
    byEmployee.set(row.employeeId, list);
  }

  const found: RosterWarning[] = [];
  for (const employeeId of employeeIds.sort()) {
    const rows = byEmployee.get(employeeId);
    if (!rows?.length) continue;
    const timeZone = await resolveBusinessTimeZone(c, tx, rows[0]?.locationId);
    const rostered: RosteredShift[] = rows.map((row) => ({
      date: row.date,
      startTime: row.startTime,
      endTime: row.endTime,
      breakMinutes: row.breakMinutes,
      minimumRestHours: restRequiredOn(
        requirements,
        employeeId,
        row.date,
        policy,
      ),
    }));
    const changed = changedByEmployee.get(employeeId) ?? new Set<string>();
    for (const warning of findWorkingTimeWarnings(rostered, {
      timeZone,
      limits: policy,
    })) {
      if (concerns(warning, changed)) found.push({ ...warning, employeeId });
    }
  }
  found.sort(
    (a, b) =>
      a.employeeId.localeCompare(b.employeeId) ||
      a.date.localeCompare(b.date) ||
      a.kind.localeCompare(b.kind),
  );
  return {
    warnings: found.slice(0, ROSTER_WARNINGS_MAX),
    warningCount: found.length,
  };
}
