import { z } from "zod";

// The worker's category definitions in core supply the periods and limits.
export const RetentionCategorySchema = z.enum([
  "time_records",
  "leave_records",
  "audit_log",
  "deleted_documents",
  "statutory_documents",
  "notifications",
  "invitations",
]);
export type RetentionCategory = z.infer<typeof RetentionCategorySchema>;

const PeriodSchema = z.strictObject({
  category: RetentionCategorySchema,
  retentionDays: z.number().int().positive(),
});

export const RetentionSettingsPatchSchema = z.strictObject({
  periods: z
    .array(PeriodSchema)
    .min(1)
    .max(RetentionCategorySchema.options.length)
    .refine(
      (periods) =>
        new Set(periods.map((period) => period.category)).size ===
        periods.length,
      {
        message: "Each retention category may appear once",
      },
    ),
});
export type RetentionSettingsPatch = z.infer<
  typeof RetentionSettingsPatchSchema
>;

const RetentionRunCategorySchema = z.object({
  retentionDays: z.number().int().positive(),
  cutoffDate: z.string().date(),
  eligible: z.number().int().nonnegative(),
  // Historical retention.run entries predate enforcement.
  affected: z.number().int().nonnegative().default(0),
  heldBack: z.number().int().nonnegative().optional(),
});

export const RetentionRunViewSchema = z.object({
  runDate: z.string().date(),
  enforced: z.boolean().default(false),
  categories: z.partialRecord(
    RetentionCategorySchema,
    RetentionRunCategorySchema,
  ),
});
export type RetentionRunView = z.infer<typeof RetentionRunViewSchema>;

export const RetentionSettingsSchema = z.object({
  maxDays: z.number().int().positive(),
  policies: z.array(
    PeriodSchema.extend({
      defaultDays: z.number().int().positive(),
      legalMinimumDays: z.number().int().positive().nullable(),
      enforcementEnabled: z.boolean(),
    }),
  ),
  lastRun: RetentionRunViewSchema.nullable(),
});
export type RetentionSettings = z.infer<typeof RetentionSettingsSchema>;
