import type { Context } from "hono";
import type { Sql } from "postgres";
import { type AuthUser, GestoriaExportQuerySchema } from "@librehr/contracts";
import {
  buildGestoriaRow,
  buildXlsx,
  GESTORIA_DEFAULT_COLUMNS,
  GESTORIA_DEFAULT_LABELS,
  gestoriaTable,
  monthPeriod,
  tableCsv,
  type GestoriaColumn,
} from "@librehr/core";
import { AuditRepository, ReportRepository, withTenant } from "@librehr/db";
import { buildPeriodTimesheets } from "@librehr/time-export";
import { businessZoneResolver } from "../lib/business-date.js";
import { AppError } from "../errors/index.js";
import { daysOff, loadReportPeriod } from "../lib/report-period.js";
import { parseQuery } from "../lib/validate.js";

const MAX_MONTHLY_EMPLOYEE_DAYS = 5_000 * 31;
const TIMESHEET_BATCH_SIZE = 250;

const XLSX_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * RPT-002 monthly gestoría export for administrators, as CSV or XLSX: one
 * row per employee employed (or with recorded work) in the month, with the
 * columns and headers of the request's column mapping. Absences are
 * approved leave by coarse category, never a reason. Built in the request
 * (capped at 155,000 employee-days): the worker holds no envelope key to
 * decrypt the DNI/NIE (ADR 0009). Every export is audited (ADM-002).
 */
export function createGestoriaExportHandler(
  sql: Sql,
  options: { maxEmployeeDays?: number | undefined } = {},
) {
  const maxEmployeeDays = options.maxEmployeeDays ?? MAX_MONTHLY_EMPLOYEE_DAYS;
  return async (c: Context) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const query = parseQuery(c, GestoriaExportQuerySchema);
    const month = query.periodYearMonth;
    const period = monthPeriod(month);
    const columns: GestoriaColumn[] = query.columns
      ? query.columns.map(({ key, label }) => ({
          key,
          label: label ?? GESTORIA_DEFAULT_LABELS[key],
        }))
      : GESTORIA_DEFAULT_COLUMNS.map((key) => ({
          key,
          label: GESTORIA_DEFAULT_LABELS[key],
        }));
    const withNationalId = columns.some((col) => col.key === "nationalId");

    const table = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const population = await loadReportPeriod(tx, period, maxEmployeeDays);
        if (
          population.some((employee) => employee.employmentPeriods === null)
        ) {
          throw new AppError({
            status: 409,
            title: "Report unavailable",
            code: "REPORT_DATA_INCOMPLETE",
            detail: "Complete employment dates are required for the export",
          });
        }
        const identities = await new ReportRepository().getPayrollIdentities(
          tx,
          population.map((employee) => employee.id),
          period.startDate,
          period.endDate,
          withNationalId,
        );
        const zones = businessZoneResolver(c, tx);
        const rows = [];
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
            if (!timesheet) throw new Error("Missing monthly timesheet");
            const identity = identities.get(employee.id);
            rows.push(
              buildGestoriaRow({
                period: month,
                ...period,
                employeeId: employee.id,
                nationalId: identity?.nationalId ?? null,
                firstName: employee.firstName,
                lastName: employee.lastName,
                contractType: identity?.contractType ?? null,
                employmentPeriods: employee.employmentPeriods,
                plannedDays: employee.plannedDates.length,
                absences: employee.absences.map((absence) => ({
                  category: absence.category,
                  isPaid: absence.isPaid,
                  days: [...absence.days.values()].reduce((a, b) => a + b, 0),
                })),
                timesheetDays: timesheet.ok ? timesheet.days : null,
                daysOff: daysOff(employee),
              }),
            );
          }
        }
        rows.sort(
          (a, b) =>
            String(a.lastName).localeCompare(String(b.lastName)) ||
            String(a.firstName).localeCompare(String(b.firstName)) ||
            String(a.employeeId).localeCompare(String(b.employeeId)),
        );
        // ADM-002: exports (and DNI/NIE disclosure) are audited, without
        // names or identifiers in the metadata.
        await new AuditRepository().log(tx, {
          actorId: user.id,
          action: "report.gestoria_export",
          resourceType: "report",
          metadata: {
            period: month,
            format: query.format,
            columns: columns.map((column) => column.key),
            employeeCount: rows.length,
            includesNationalId: withNationalId,
          },
        });
        return gestoriaTable(rows, columns);
      },
    );

    const filename = `gestoria-${month}.${query.format}`;
    const headers = {
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    };
    if (query.format === "xlsx") {
      const bytes = buildXlsx(`Gestoria ${month}`, table);
      return c.body(bytes.slice().buffer, 200, {
        ...headers,
        "Content-Type": XLSX_TYPE,
      });
    }
    // BOM: spreadsheet apps then read the UTF-8 names correctly.
    return c.body(`\uFEFF${tableCsv(table)}`, 200, {
      ...headers,
      "Content-Type": "text/csv; charset=utf-8",
    });
  };
}
