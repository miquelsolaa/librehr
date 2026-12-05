import { z } from "zod";
import { HeadcountMetricsSchema } from "./reports.js";

/**
 * RPT-001: the summary builds every employee's timesheet in the request, so
 * employees × days of the period is capped, as the synchronous TIM-006
 * export is.
 */
export const REPORT_MAX_EMPLOYEE_DAYS = 50_000;

/**
 * Default smallest group whose absence figures are shown
 * (REPORT_MIN_GROUP_SIZE). Below it a department's figures, and the
 * category split of the whole organization, are suppressed.
 */
export const DEFAULT_REPORT_MIN_GROUP_SIZE = 5;

export const ReportsSummaryQuerySchema = z
  .object({
    startDate: z.string().date(),
    endDate: z.string().date(),
  })
  .refine((value) => value.startDate <= value.endDate, {
    message: "startDate must be on or before endDate",
    path: ["endDate"],
  });
export type ReportsSummaryQuery = z.infer<typeof ReportsSummaryQuerySchema>;

export const AbsenceCategorySchema = z.enum([
  "vacation",
  "paid_leave",
  "sick",
  "parental",
  "unpaid",
  "other",
]);
export type AbsenceCategory = z.infer<typeof AbsenceCategorySchema>;

export const TurnoverSummarySchema = HeadcountMetricsSchema.extend({
  leaversByGroup: z.object({
    voluntary: z.number().int(),
    involuntary: z.number().int(),
    end_of_contract: z.number().int(),
    retirement: z.number().int(),
    other: z.number().int(),
  }),
  voluntaryTurnoverRatePercent: z.number(),
});

export const DepartmentAbsenceRowSchema = z.object({
  /** Null groups employees without a primary department. */
  departmentId: z.guid().nullable(),
  departmentName: z.string().nullable(),
  employees: z.number().int(),
  /** True when the group is too small to show its absence figures. */
  suppressed: z.boolean(),
  plannedDays: z.number().nullable(),
  absentDays: z.number().nullable(),
  absenceRatePercent: z.number().nullable(),
});

export const AbsenceSummarySchema = z.object({
  employees: z.number().int(),
  plannedDays: z.number(),
  absentDays: z.number(),
  absenceRatePercent: z.number(),
  /** Null when the organization is below the suppression threshold. */
  byCategory: z.record(AbsenceCategorySchema, z.number()).nullable(),
  byDepartment: z.array(DepartmentAbsenceRowSchema),
});

export const OvertimeSummarySchema = z.object({
  employees: z.number().int(),
  employeesWithoutSchedule: z.number().int(),
  employeesWithOvertime: z.number().int(),
  workedMinutes: z.number().int(),
  expectedMinutes: z.number().int(),
  overtimeMinutes: z.number().int(),
  undertimeMinutes: z.number().int(),
});

export const ReportsSummaryResponseSchema = z.object({
  periodStart: z.string().date(),
  periodEnd: z.string().date(),
  turnover: TurnoverSummarySchema,
  absences: AbsenceSummarySchema,
  overtime: OvertimeSummarySchema,
  /** The minimum group size applied to absence figures. */
  minGroupSize: z.number().int(),
});
export type ReportsSummaryResponse = z.infer<
  typeof ReportsSummaryResponseSchema
>;
