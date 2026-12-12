import type { Context } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  REPORT_MAX_EMPLOYEE_DAYS,
  ReportsSummaryQuerySchema,
  type ReportsSummaryResponse,
} from "@librehr/contracts";
import {
  periodOvertime,
  summarizeAbsences,
  summarizeOvertime,
  summarizeTurnover,
} from "@librehr/core";
import { DepartmentRepository, withTenant } from "@librehr/db";
import { businessZoneResolver } from "../lib/business-date.js";
import { loadHeadcountSnapshots } from "../lib/headcount-source.js";
import { buildPeriodTimesheets } from "@librehr/time-export";
import { daysOff, loadReportPeriod } from "../lib/report-period.js";
import { parseQuery } from "../lib/validate.js";

/** Employees whose timesheets are loaded together. */
const TIMESHEET_BATCH_SIZE = 250;

export interface ReportSummaryOptions {
  /** REPORT_MIN_GROUP_SIZE: smallest group whose absences are shown. */
  minGroupSize: number;
  /** Overrides REPORT_MAX_EMPLOYEE_DAYS (tests). */
  maxEmployeeDays?: number | undefined;
}

/**
 * RPT-001 HR summary for administrators: turnover, absence rate by coarse
 * category and by department (small groups suppressed), and overtime
 * against the schedule. Absences are approved leave requests counted on
 * planned working days; holidays and absence days owe no hours.
 */
export function createSummaryHandler(sql: Sql, options: ReportSummaryOptions) {
  const maxEmployeeDays = options.maxEmployeeDays ?? REPORT_MAX_EMPLOYEE_DAYS;
  return async (c: Context) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const period = parseQuery(c, ReportsSummaryQuerySchema);
    const body = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx): Promise<ReportsSummaryResponse> => {
        const snapshots = await loadHeadcountSnapshots(tx);
        const population = (
          await loadReportPeriod(tx, period, maxEmployeeDays)
        ).filter((employee) => employee.employed);
        const zones = businessZoneResolver(c, tx);
        // Batched like the gestoria export: the events and schedules of a
        // batch come from two queries, not two per employee.
        const balances = [];
        for (
          let start = 0;
          start < population.length;
          start += TIMESHEET_BATCH_SIZE
        ) {
          const batch = population.slice(start, start + TIMESHEET_BATCH_SIZE);
          const timesheets = await buildPeriodTimesheets(
            tx,
            batch.map((employee) => ({
              employeeId: employee.id,
              locationId: employee.locationId,
              employmentPeriods: employee.employmentPeriods,
            })),
            period,
            zones,
          );
          for (const employee of batch) {
            const timesheet = timesheets.get(employee.id);
            if (!timesheet) throw new Error("Missing period timesheet");
            balances.push(
              timesheet.ok
                ? periodOvertime(timesheet.days, daysOff(employee))
                : null,
            );
          }
        }
        const absences = summarizeAbsences(
          population.map((employee) => ({
            employeeId: employee.id,
            departmentId: employee.departmentId,
            plannedDays: employee.plannedDates.length,
          })),
          population.flatMap((employee) =>
            employee.absences.map((absence) => ({
              employeeId: employee.id,
              category: absence.category,
              days: [...absence.days.values()].reduce((a, b) => a + b, 0),
            })),
          ),
          { minGroupSize: options.minGroupSize },
        );
        const names = new Map(
          (await new DepartmentRepository().findMany(tx)).map((d) => [
            d.id,
            d.name,
          ]),
        );
        return {
          periodStart: period.startDate,
          periodEnd: period.endDate,
          turnover: summarizeTurnover(
            snapshots,
            period.startDate,
            period.endDate,
          ),
          absences: {
            ...absences,
            byDepartment: absences.byDepartment.map((row) => ({
              ...row,
              departmentName: row.departmentId
                ? (names.get(row.departmentId) ?? null)
                : null,
            })),
          },
          overtime: summarizeOvertime(balances),
          minGroupSize: options.minGroupSize,
        };
      },
    );
    return c.json(body);
  };
}
