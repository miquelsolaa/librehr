import { z } from "zod";

/**
 * TIM-005: bounds an administrator may set for the organization's
 * working-time policy. Wide enough for any collective agreement or special
 * regime, narrow enough to catch a typo (e.g. 400 weekly hours).
 */
export const WORKING_TIME_POLICY_BOUNDS = {
  minimumDailyRestHours: { min: 1, max: 24 },
  maximumDailyHours: { min: 1, max: 24 },
  maximumWeeklyHours: { min: 1, max: 80 },
} as const;

const hours = (bounds: { min: number; max: number }) =>
  z.number().min(bounds.min).max(bounds.max).multipleOf(0.25);

/** Per ISO week (Monday to Sunday) or averaged over the calendar year. */
export const WeeklyHoursAveragingSchema = z.enum(["iso_week", "annual"]);
export type WeeklyHoursAveraging = z.infer<typeof WeeklyHoursAveragingSchema>;

export const WorkingTimePolicySchema = z.object({
  minimumDailyRestHours: hours(
    WORKING_TIME_POLICY_BOUNDS.minimumDailyRestHours,
  ),
  maximumDailyHours: hours(WORKING_TIME_POLICY_BOUNDS.maximumDailyHours),
  maximumWeeklyHours: hours(WORKING_TIME_POLICY_BOUNDS.maximumWeeklyHours),
  weeklyHoursAveraging: WeeklyHoursAveragingSchema,
});
export type WorkingTimePolicy = z.infer<typeof WorkingTimePolicySchema>;

/** GET/PATCH /v1/settings/working-time response. */
export const WorkingTimePolicySettingsSchema = z.object({
  /** The policy in force: the stored one, else `defaults`. */
  policy: WorkingTimePolicySchema,
  /** Spanish statutory values (ET arts. 34.1 and 34.3). */
  defaults: WorkingTimePolicySchema,
  /** False while the organization has never saved a policy. */
  configured: z.boolean(),
});
export type WorkingTimePolicySettings = z.infer<
  typeof WorkingTimePolicySettingsSchema
>;

/**
 * Change some fields; the rest keep their current value. The daily maximum
 * may not exceed the weekly one (checked on the merged policy: 422
 * `INVALID_WORKING_TIME_POLICY`).
 */
export const WorkingTimePolicyPatchSchema = z
  .strictObject(WorkingTimePolicySchema.partial().shape)
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "Change at least one field",
  });
export type WorkingTimePolicyPatch = z.infer<
  typeof WorkingTimePolicyPatchSchema
>;
