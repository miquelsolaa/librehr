import { datesInRange } from "../calendar/business-date.js";
import {
  isEmployedOn,
  type EmploymentPeriod,
} from "../time/employment-periods.js";
import type { DayTimesheetSummary } from "../time/timesheet-calculator.js";
import type { AbsenceCategory } from "./absence-category.js";
import { csvCell } from "./csv.js";
import { periodOvertime } from "./overtime-summary.js";
import type { XlsxCell } from "./xlsx.js";

/** Columns a gestoría export can carry (RPT-002), in default order. */
export const GESTORIA_COLUMN_KEYS = [
  "period",
  "nationalId",
  "lastName",
  "firstName",
  "contractType",
  "employedDays",
  "plannedDays",
  "workedDays",
  "vacationDays",
  "paidLeaveDays",
  "sickDays",
  "parentalDays",
  "unpaidDays",
  "otherDays",
  "unpaidAbsenceDays",
  "workedHours",
  "expectedHours",
  "overtimeHours",
  "employeeId",
] as const;
export type GestoriaColumnKey = (typeof GESTORIA_COLUMN_KEYS)[number];

/** Columns exported when the request names none. */
export const GESTORIA_DEFAULT_COLUMNS: readonly GestoriaColumnKey[] = [
  "period",
  "employeeId",
  "lastName",
  "firstName",
  "contractType",
  "employedDays",
  "workedDays",
  "vacationDays",
  "paidLeaveDays",
  "sickDays",
  "parentalDays",
  "unpaidDays",
  "otherDays",
  "overtimeHours",
];

/** Default header of each column (Spanish: the export is for gestorías). */
export const GESTORIA_DEFAULT_LABELS: Readonly<
  Record<GestoriaColumnKey, string>
> = {
  period: "Periodo",
  nationalId: "NIF_NIE",
  lastName: "Apellidos",
  firstName: "Nombre",
  contractType: "Tipo_Contrato",
  employedDays: "Dias_Alta",
  plannedDays: "Dias_Laborables",
  workedDays: "Dias_Trabajados",
  vacationDays: "Dias_Vacaciones",
  paidLeaveDays: "Dias_Permiso_Retribuido",
  sickDays: "Dias_IT",
  parentalDays: "Dias_Nacimiento_Cuidado",
  unpaidDays: "Dias_No_Retribuidos",
  otherDays: "Dias_Otras_Ausencias",
  unpaidAbsenceDays: "Dias_Ausencia_Sin_Sueldo",
  workedHours: "Horas_Trabajadas",
  expectedHours: "Horas_Previstas",
  overtimeHours: "Horas_Extras",
  employeeId: "Id_Empleado",
};

export type GestoriaRow = Record<GestoriaColumnKey, string | number | null>;

export interface GestoriaRowInput {
  /** `YYYY-MM`. */
  period: string;
  startDate: string;
  endDate: string;
  employeeId: string;
  nationalId: string | null;
  firstName: string;
  lastName: string;
  contractType: string | null;
  employmentPeriods: readonly EmploymentPeriod[] | null;
  /** Working days while employed (working week minus holidays). */
  plannedDays: number;
  /** Approved absences: working days in the month per absence. */
  absences: readonly {
    category: AbsenceCategory;
    isPaid: boolean;
    days: number;
  }[];
  /** The month's timesheet; null without a configured schedule. */
  timesheetDays:
    | readonly Pick<
        DayTimesheetSummary,
        "date" | "totalWorkedMinutes" | "expectedHours"
      >[]
    | null;
  /** Share of each day not owed (holidays, absences). */
  daysOff: ReadonlyMap<string, number>;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const hours = (minutes: number) => round2(minutes / 60);

/**
 * One employee's month for the gestoría (RPT-002): days employed (calendar
 * days, the usual payroll basis), planned and worked days, absent working
 * days by coarse category, unpaid absence days across categories, and
 * worked, expected and overtime hours (net monthly balance after holidays
 * and absences). Time columns are null without a configured schedule.
 *
 * @example
 * buildGestoriaRow({ ...input, absences: [{ category: "vacation", isPaid: true, days: 2 }] }).vacationDays; // => 2
 */
export function buildGestoriaRow(input: GestoriaRowInput): GestoriaRow {
  const byCategory: Record<AbsenceCategory, number> = {
    vacation: 0,
    paid_leave: 0,
    sick: 0,
    parental: 0,
    unpaid: 0,
    other: 0,
  };
  let unpaidAbsenceDays = 0;
  for (const absence of input.absences) {
    byCategory[absence.category] += absence.days;
    if (!absence.isPaid) unpaidAbsenceDays += absence.days;
  }
  const employedDays = datesInRange(input.startDate, input.endDate).filter(
    (date) => isEmployedOn(input.employmentPeriods, date),
  ).length;
  const time = input.timesheetDays
    ? periodOvertime(input.timesheetDays, input.daysOff)
    : null;
  return {
    period: input.period,
    nationalId: input.nationalId,
    lastName: input.lastName,
    firstName: input.firstName,
    contractType: input.contractType,
    employedDays,
    plannedDays: input.plannedDays,
    workedDays: input.timesheetDays
      ? input.timesheetDays.filter((day) => day.totalWorkedMinutes > 0).length
      : null,
    vacationDays: round2(byCategory.vacation),
    paidLeaveDays: round2(byCategory.paid_leave),
    sickDays: round2(byCategory.sick),
    parentalDays: round2(byCategory.parental),
    unpaidDays: round2(byCategory.unpaid),
    otherDays: round2(byCategory.other),
    unpaidAbsenceDays: round2(unpaidAbsenceDays),
    workedHours: time ? hours(time.workedMinutes) : null,
    expectedHours: time ? hours(time.expectedMinutes) : null,
    overtimeHours: time ? hours(time.overtimeMinutes) : null,
    employeeId: input.employeeId,
  };
}

/** A column of the export and its header text (column mapping). */
export interface GestoriaColumn {
  key: GestoriaColumnKey;
  label: string;
}

/** Header row plus one row per employee, in the chosen column order. */
export function gestoriaTable(
  rows: readonly GestoriaRow[],
  columns: readonly GestoriaColumn[],
): XlsxCell[][] {
  return [
    columns.map((column) => column.label),
    ...rows.map((row) => columns.map((column) => row[column.key])),
  ];
}

/**
 * RFC 4180 CSV of a table (CRLF line ends). Text cells are guarded against
 * spreadsheet formula injection; numbers are written as numbers.
 *
 * @example
 * tableCsv([["Nombre", "Dias"], ["=cmd", 2]]); // => "Nombre,Dias\r\n'=cmd,2\r\n"
 */
export function tableCsv(table: readonly (readonly XlsxCell[])[]): string {
  return table
    .map((row) => row.map((cell) => csvCell(cell)).join(",") + "\r\n")
    .join("");
}
