import { z } from "zod";
import { MembershipTargetTypeSchema } from "./memberships.js";

/**
 * ORG-007: optional breakdown on the period's end date. `groupBy=group`
 * (teams, projects and areas) only has the membership basis; `basis` defaults to
 * "primary" for departments and "membership" for groups.
 */
export const HeadcountBreakdownGroupBySchema = z.enum(["department", "group"]);
export const HeadcountBreakdownBasisSchema = z.enum(["primary", "membership"]);

export const HeadcountReportQuerySchema = z
  .object({
    startDate: z.string().date(),
    endDate: z.string().date(),
    groupBy: HeadcountBreakdownGroupBySchema.optional(),
    basis: HeadcountBreakdownBasisSchema.optional(),
  })
  .refine((value) => value.startDate <= value.endDate)
  .refine((value) => !value.basis || value.groupBy, {
    message: "basis requires groupBy",
    path: ["basis"],
  })
  .refine(
    (value) => !(value.groupBy === "group" && value.basis === "primary"),
    {
      message: "Groups have no primary members",
      path: ["basis"],
    },
  );
export type HeadcountReportQuery = z.infer<typeof HeadcountReportQuerySchema>;

export const HeadcountMetricsSchema = z.object({
  startingHeadcount: z.number().int(),
  endingHeadcount: z.number().int(),
  joinersCount: z.number().int(),
  leaversCount: z.number().int(),
  netChange: z.number().int(),
  turnoverRatePercent: z.number(),
});
export type HeadcountMetrics = z.infer<typeof HeadcountMetricsSchema>;

export const HeadcountBreakdownRowSchema = z.object({
  type: MembershipTargetTypeSchema,
  id: z.guid(),
  name: z.string(),
  headcount: z.number().int(),
  /** Primary members count 1; secondaries their allocation (null = 100%). */
  fte: z.number(),
});
export type HeadcountBreakdownRow = z.infer<typeof HeadcountBreakdownRowSchema>;

export const HeadcountBreakdownSchema = z.object({
  groupBy: HeadcountBreakdownGroupBySchema,
  basis: HeadcountBreakdownBasisSchema,
  /** The period end date: memberships and employment on that day. */
  asOf: z.string().date(),
  /** True on the membership basis: one person can count in several rows. */
  totalsOverlap: z.boolean(),
  rows: z.array(HeadcountBreakdownRowSchema),
});
export type HeadcountBreakdown = z.infer<typeof HeadcountBreakdownSchema>;

export const HeadcountReportResponseSchema = z.object({
  periodStart: z.string().date(),
  periodEnd: z.string().date(),
  headcount: HeadcountMetricsSchema,
  /** Present only when the query has groupBy. */
  breakdown: HeadcountBreakdownSchema.optional(),
});
export type HeadcountReportResponse = z.infer<
  typeof HeadcountReportResponseSchema
>;

/** RPT-002 export columns; mirrors GESTORIA_COLUMN_KEYS in core. */
export const GestoriaColumnKeySchema = z.enum([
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
]);
export type GestoriaColumnKey = z.infer<typeof GestoriaColumnKeySchema>;

/** A header label: letters, digits, spaces and `_ . - ( ) /`, 1-64 chars. */
const GESTORIA_LABEL = /^[\p{L}\p{N} _.()/-]{1,64}$/u;

/**
 * RPT-002 column mapping: comma-separated column keys in export order, each
 * optionally renamed with `key:Label`, e.g. `nationalId:DNI,lastName,workedDays:Dias`.
 */
export const GestoriaColumnsParamSchema = z
  .string()
  .max(2000)
  .transform((value, ctx) => {
    const columns: { key: GestoriaColumnKey; label?: string }[] = [];
    for (const part of value.split(",")) {
      const [rawKey = "", ...rest] = part.split(":");
      const key = GestoriaColumnKeySchema.safeParse(rawKey.trim());
      const label = rest.length ? rest.join(":").trim() : undefined;
      if (
        !key.success ||
        (label !== undefined && !GESTORIA_LABEL.test(label))
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Unknown column or invalid label",
        });
        return z.NEVER;
      }
      if (columns.some((column) => column.key === key.data)) {
        ctx.addIssue({ code: "custom", message: "Duplicate column" });
        return z.NEVER;
      }
      columns.push(
        label === undefined ? { key: key.data } : { key: key.data, label },
      );
    }
    return columns;
  });

export const GestoriaExportQuerySchema = z.object({
  periodYearMonth: z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/), // YYYY-MM
  format: z.enum(["csv", "xlsx"]).default("csv"),
  columns: GestoriaColumnsParamSchema.optional(),
});
export type GestoriaExportQuery = z.infer<typeof GestoriaExportQuerySchema>;
