import {
  type AbsenceCategory,
  emptyCategoryTotals,
} from "./absence-category.js";

/** An employee in the report scope and their working days in the period. */
export interface AbsenceSummaryEmployee {
  employeeId: string;
  departmentId: string | null;
  /** Working days while employed in the period (working week minus holidays). */
  plannedDays: number;
}

/** Absent working days of one employee in one category, in the period. */
export interface AbsenceSummaryEntry {
  employeeId: string;
  category: AbsenceCategory;
  days: number;
}

export interface AbsenceSummaryOptions {
  /**
   * Smallest group whose absence figures are shown. Departments below it,
   * and the category split of an organization below it, are suppressed so
   * aggregated figures cannot point at one person's sickness or parental
   * leave (special category data).
   */
  minGroupSize: number;
}

export interface DepartmentAbsenceRow {
  departmentId: string | null;
  employees: number;
  suppressed: boolean;
  plannedDays: number | null;
  absentDays: number | null;
  absenceRatePercent: number | null;
}

export interface AbsenceSummary {
  employees: number;
  plannedDays: number;
  absentDays: number;
  absenceRatePercent: number;
  /** Null when the organization has fewer than `minGroupSize` employees. */
  byCategory: Record<AbsenceCategory, number> | null;
  byDepartment: DepartmentAbsenceRow[];
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const rate = (absent: number, planned: number) =>
  planned > 0 ? round2((absent / planned) * 100) : 0;

/**
 * Aggregates absences into an absence rate (absent working days over planned
 * working days), a split by coarse category and a split by department, with
 * small-group suppression (RPT-001).
 *
 * Absences of employees outside `employees` are ignored, and each employee's
 * absent days are capped at their planned days so the rate stays within
 * 0-100%. A department below `minGroupSize` is suppressed; when that leaves
 * exactly one suppressed row, the smallest shown row is suppressed too, so
 * the hidden figures cannot be derived from the total.
 *
 * @example
 * summarizeAbsences(
 *   [{ employeeId: "a", departmentId: null, plannedDays: 20 }],
 *   [{ employeeId: "a", category: "vacation", days: 5 }],
 *   { minGroupSize: 1 },
 * ).absenceRatePercent; // => 25
 */
export function summarizeAbsences(
  employees: readonly AbsenceSummaryEmployee[],
  entries: readonly AbsenceSummaryEntry[],
  options: AbsenceSummaryOptions,
): AbsenceSummary {
  const byEmployee = new Map<string, Map<AbsenceCategory, number>>();
  for (const entry of entries) {
    const categories = byEmployee.get(entry.employeeId) ?? new Map();
    categories.set(
      entry.category,
      (categories.get(entry.category) ?? 0) + entry.days,
    );
    byEmployee.set(entry.employeeId, categories);
  }

  const byCategory = emptyCategoryTotals();
  const departments = new Map<
    string | null,
    { employees: number; planned: number; absent: number }
  >();
  let planned = 0;
  let absent = 0;
  for (const employee of employees) {
    const categories = byEmployee.get(employee.employeeId);
    const raw = categories
      ? [...categories.values()].reduce((sum, days) => sum + days, 0)
      : 0;
    // Scale every category down when overlapping data exceeds planned days.
    const scale =
      raw > employee.plannedDays && raw > 0 ? employee.plannedDays / raw : 1;
    for (const [category, days] of categories ?? [])
      byCategory[category] += days * scale;
    const taken = raw * scale;
    planned += employee.plannedDays;
    absent += taken;
    const row = departments.get(employee.departmentId) ?? {
      employees: 0,
      planned: 0,
      absent: 0,
    };
    row.employees += 1;
    row.planned += employee.plannedDays;
    row.absent += taken;
    departments.set(employee.departmentId, row);
  }

  const rows = [...departments.entries()].map(([departmentId, row]) => ({
    departmentId,
    row,
    suppressed: row.employees < options.minGroupSize,
  }));
  if (rows.filter((item) => item.suppressed).length === 1) {
    const smallest = rows
      .filter((item) => !item.suppressed)
      .sort(
        (a, b) =>
          a.row.employees - b.row.employees ||
          String(a.departmentId).localeCompare(String(b.departmentId)),
      )[0];
    if (smallest) smallest.suppressed = true;
  }

  for (const category of Object.keys(byCategory) as AbsenceCategory[])
    byCategory[category] = round2(byCategory[category]);

  return {
    employees: employees.length,
    plannedDays: round2(planned),
    absentDays: round2(absent),
    absenceRatePercent: rate(absent, planned),
    byCategory: employees.length < options.minGroupSize ? null : byCategory,
    byDepartment: rows.map(({ departmentId, row, suppressed }) => ({
      departmentId,
      employees: row.employees,
      suppressed,
      plannedDays: suppressed ? null : round2(row.planned),
      absentDays: suppressed ? null : round2(row.absent),
      absenceRatePercent: suppressed ? null : rate(row.absent, row.planned),
    })),
  };
}
