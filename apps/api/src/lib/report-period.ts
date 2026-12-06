import {
  absenceCategory,
  absenceDaysByDate,
  inclusiveDayCount,
  plannedWorkingDates,
  type AbsenceCategory,
  type EmploymentPeriod,
  type LocalPeriodTimesheetResult,
} from "@librehr/core";
import {
  EmployeeRepository,
  HolidayRepository,
  loadEmploymentPeriods,
  ReportRepository,
  type TenantTx,
} from "@librehr/db";
import { buildTimesheet, type ZoneResolver } from "@librehr/time-export";
import { AppError } from "../errors/index.js";

export interface ReportPeriod {
  startDate: string;
  endDate: string;
}

/** Working days of one approved absence inside the period, by date. */
export interface PeriodAbsence {
  category: AbsenceCategory;
  isPaid: boolean;
  days: Map<string, number>;
}

/** An employee listed in a report period (RPT-001, RPT-002). */
export interface ReportPeriodEmployee {
  id: string;
  departmentId: string | null;
  locationId: string | null;
  firstName: string;
  lastName: string;
  /** Null: employment unknown (legacy), employed every day. */
  employmentPeriods: EmploymentPeriod[] | null;
  /** True when employed on at least one day of the period. */
  employed: boolean;
  /** Working days while employed (working week minus location holidays). */
  plannedDates: string[];
  holidays: Set<string>;
  /** Approved absences, clipped to the planned dates. */
  absences: PeriodAbsence[];
}

const employeeRepo = new EmployeeRepository();
const holidayRepo = new HolidayRepository();
const reportRepo = new ReportRepository();

/**
 * Throws 422 REPORT_TOO_LARGE when employees × days exceeds `max`: each
 * employee's timesheet is built in the request.
 */
function assertReportSize(
  employees: number,
  period: ReportPeriod,
  max: number,
): void {
  const employeeDays =
    Math.max(1, employees) *
    inclusiveDayCount(period.startDate, period.endDate);
  if (employeeDays > max)
    throw new AppError({
      status: 422,
      title: "Report Too Large",
      code: "REPORT_TOO_LARGE",
      detail: `A report can cover at most ${max} employee-days (employees × days of the period). Request a shorter period.`,
    });
}

async function holidaysByLocation(
  tx: TenantTx,
  locationIds: readonly (string | null)[],
  period: ReportPeriod,
): Promise<Map<string, Set<string>>> {
  const first = Number(period.startDate.slice(0, 4));
  const last = Number(period.endDate.slice(0, 4));
  const result = new Map<string, Set<string>>();
  for (const locationId of new Set(locationIds)) {
    if (!locationId) continue;
    const dates = new Set<string>();
    for (let year = first; year <= last; year++)
      for (const holiday of await holidayRepo.getHolidaysForLocation(
        tx,
        locationId,
        year,
      ))
        dates.add(holiday.date);
    result.set(locationId, dates);
  }
  return result;
}

/**
 * Everyone employed (or with recorded work) in the period, with their
 * planned working days and approved absences. Location holidays apply as in
 * leave requests; an employee without a location has none.
 */
export async function loadReportPeriod(
  tx: TenantTx,
  period: ReportPeriod,
  maxEmployeeDays: number,
): Promise<ReportPeriodEmployee[]> {
  const listed = await employeeRepo.listEmployedDuring(
    tx,
    period.startDate,
    period.endDate,
  );
  assertReportSize(listed.length, period, maxEmployeeDays);
  const ids = listed.map((employee) => employee.id);
  const periods = await loadEmploymentPeriods(
    tx,
    ids,
    period.startDate,
    period.endDate,
  );
  const holidays = await holidaysByLocation(
    tx,
    listed.map((employee) => employee.locationId),
    period,
  );
  const absenceRows = await reportRepo.getApprovedAbsences(
    tx,
    period.startDate,
    period.endDate,
  );
  const absencesByEmployee = new Map<string, (typeof absenceRows)[number][]>();
  for (const row of absenceRows) {
    const rows = absencesByEmployee.get(row.employeeId) ?? [];
    rows.push(row);
    absencesByEmployee.set(row.employeeId, rows);
  }
  return listed.map((employee) => {
    const employmentPeriods = periods.get(employee.id) ?? null;
    const own = employee.locationId
      ? (holidays.get(employee.locationId) ?? new Set<string>())
      : new Set<string>();
    const plannedDates = plannedWorkingDates({
      ...period,
      holidays: own,
      employmentPeriods,
    });
    const planned = new Set(plannedDates);
    const absences = (absencesByEmployee.get(employee.id) ?? []).map((row) => {
      const days = absenceDaysByDate(row, {
        rangeStart: period.startDate,
        rangeEnd: period.endDate,
        holidays: own,
      });
      for (const date of days.keys()) if (!planned.has(date)) days.delete(date);
      return {
        category: absenceCategory({
          code: row.leaveTypeCode,
          isPaid: row.leaveTypeIsPaid,
        }),
        isPaid: row.leaveTypeIsPaid,
        days,
      };
    });
    return {
      id: employee.id,
      departmentId: employee.departmentId,
      locationId: employee.locationId,
      firstName: employee.firstName,
      lastName: employee.lastName,
      employmentPeriods,
      employed: employmentPeriods === null || employmentPeriods.length > 0,
      plannedDates,
      holidays: own,
      absences,
    };
  });
}

/**
 * The share of each day not owed to the schedule: 1 on a location holiday,
 * else the absence fraction taken (capped at 1).
 */
export function daysOff(employee: ReportPeriodEmployee): Map<string, number> {
  const off = new Map<string, number>();
  for (const date of employee.holidays) off.set(date, 1);
  for (const absence of employee.absences)
    for (const [date, fraction] of absence.days)
      off.set(date, Math.min(1, (off.get(date) ?? 0) + fraction));
  return off;
}

/** The employee's TIM-004 timesheet for the period, in their business zone. */
export async function loadPeriodTimesheet(
  tx: TenantTx,
  zones: ZoneResolver,
  employee: ReportPeriodEmployee,
  period: ReportPeriod,
): Promise<LocalPeriodTimesheetResult> {
  const { timesheet } = await buildTimesheet(
    tx,
    {
      employeeId: employee.id,
      locationId: employee.locationId,
      ...period,
      employmentPeriods: employee.employmentPeriods,
    },
    zones,
  );
  return timesheet;
}
