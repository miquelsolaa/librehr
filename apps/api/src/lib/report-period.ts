import {
  absenceCategory,
  absenceDaysByDate,
  inclusiveDayCount,
  plannedWorkingDates,
  type AbsenceCategory,
  type EmploymentPeriod,
} from "@librehr/core";
import {
  EmployeeRepository,
  loadEmploymentPeriods,
  ReportRepository,
  type TenantTx,
} from "@librehr/db";
import { AppError } from "../errors/index.js";
import { resolveLeaveHolidays } from "./leave-holidays.js";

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

/** Key of the holidays of employees without a location. */
const NO_LOCATION = "";

/**
 * Holidays per employee location, resolved as for leave requests
 * (`resolveLeaveHolidays`): a year without a calendar uses the statutory
 * one, and employees without a location get the organization's only
 * location or national holidays (finding 21). A year nothing covers adds
 * no holidays: a report cannot refuse.
 */
async function holidaysByLocation(
  tx: TenantTx,
  locationIds: readonly (string | null)[],
  period: ReportPeriod,
): Promise<Map<string, Set<string>>> {
  const result = new Map<string, Set<string>>();
  for (const locationId of new Set(locationIds)) {
    const { dates } = await resolveLeaveHolidays(tx, {
      locationId,
      firstYear: Number(period.startDate.slice(0, 4)),
      lastYear: Number(period.endDate.slice(0, 4)),
    });
    result.set(locationId ?? NO_LOCATION, dates);
  }
  return result;
}

/**
 * Everyone employed (or with recorded work) in the period, with their
 * planned working days and approved absences. Holidays apply as in leave
 * requests.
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
    const own =
      holidays.get(employee.locationId ?? NO_LOCATION) ?? new Set<string>();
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
