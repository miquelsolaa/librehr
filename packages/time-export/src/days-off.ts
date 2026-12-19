import { daysOffByDate, type ApprovedLeaveSpan } from "@librehr/core";
import {
  HolidayRepository,
  ReportRepository,
  type TenantTx,
} from "@librehr/db";

const holidayRepo = new HolidayRepository();
const reportRepo = new ReportRepository();

/**
 * TIM-004/TIM-006: the share of each day of the period each employee does
 * not owe to their schedule: holidays of their location's calendar (none
 * without a location) and their approved leave. Two kinds of query whatever
 * the batch size: approved leave once, holidays once per location and year.
 */
export async function loadDaysOff(
  tx: TenantTx,
  employees: readonly { employeeId: string; locationId: string | null }[],
  period: { startDate: string; endDate: string },
): Promise<Map<string, Map<string, number>>> {
  const holidays = new Map<string, string[]>();
  const first = Number(period.startDate.slice(0, 4));
  const last = Number(period.endDate.slice(0, 4));
  for (const { locationId } of employees) {
    if (!locationId || holidays.has(locationId)) continue;
    const dates: string[] = [];
    for (let year = first; year <= last; year++)
      for (const holiday of await holidayRepo.getHolidaysForLocation(
        tx,
        locationId,
        year,
      ))
        dates.push(holiday.date);
    holidays.set(locationId, dates);
  }
  const leave = new Map<string, ApprovedLeaveSpan[]>();
  for (const row of await reportRepo.getApprovedLeaveSpans(
    tx,
    employees.map((employee) => employee.employeeId),
    period.startDate,
    period.endDate,
  )) {
    const own = leave.get(row.employeeId) ?? [];
    own.push(row);
    leave.set(row.employeeId, own);
  }
  return new Map(
    employees.map(({ employeeId, locationId }) => [
      employeeId,
      daysOffByDate({
        ...period,
        holidays: locationId ? (holidays.get(locationId) ?? []) : [],
        absences: leave.get(employeeId) ?? [],
      }),
    ]),
  );
}
