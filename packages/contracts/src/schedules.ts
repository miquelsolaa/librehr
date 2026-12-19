import { z } from "zod";

/** TIM-005: an explicit weekly schedule for one employee from a date. */
export const CreateScheduleAssignmentSchema = z.object({
  employeeId: z.guid(),
  name: z.string().trim().min(1).max(100),
  effectiveFrom: z.string().date(),
  minimumDailyRestHours: z.number().min(0).max(24),
  rules: z
    .array(
      z.object({
        dayOfWeek: z.number().int().min(1).max(7),
        expectedHours: z.number().min(0).max(24),
        breakMinutes: z.number().int().min(0).max(1440),
      }),
    )
    .length(7)
    .refine(
      (rules) => new Set(rules.map((rule) => rule.dayOfWeek)).size === 7,
      "Configure each day exactly once",
    ),
});
export type CreateScheduleAssignment = z.infer<
  typeof CreateScheduleAssignmentSchema
>;

/**
 * A new assignment that starts after the employee's open-ended one closes
 * it the day before: `previousEffectiveTo` is that day, else null.
 */
export const CreateScheduleAssignmentResponseSchema = z.object({
  id: z.guid(),
  previousEffectiveTo: z.string().date().nullable(),
});
export type CreateScheduleAssignmentResponse = z.infer<
  typeof CreateScheduleAssignmentResponseSchema
>;
