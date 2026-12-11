import { z } from "zod";
import { optionalFilter } from "./common.js";

/** Longest roster period one request may read (a leap year). */
export const ROSTER_MAX_DAYS = 366;
/**
 * Longest period one roster generation may cover: a quarter. Longer rosters
 * are generated in several requests, each one a bounded transaction.
 */
export const ROSTER_GENERATE_MAX_DAYS = 92;
/** Most employees one roster generation may target. */
export const ROSTER_MAX_EMPLOYEES = 500;
/** Most entries one manual assignment request may carry. */
export const ROSTER_MAX_ASSIGNMENTS = 5000;
/** Longest rotation cycle, and so the most steps a pattern may have. */
export const SHIFT_PATTERN_MAX_CYCLE_DAYS = 366;
export const SHIFT_NOTES_MAX_LENGTH = 500;

const DAY_MS = 86_400_000;

/**
 * Inclusive number of calendar days between two valid `YYYY-MM-DD` dates.
 *
 * @example
 * rosterPeriodDays("2026-03-01", "2026-03-31"); // 31
 */
export function rosterPeriodDays(startDate: string, endDate: string): number {
  // Both are plain calendar dates, so UTC midnights differ by whole days.
  return (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS + 1;
}

/** A wall-clock time of day, 00:00 to 23:59. */
const ShiftTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const ShiftTypeEnum = z.enum(["morning", "afternoon", "night", "rest"]);
export type ShiftType = z.infer<typeof ShiftTypeEnum>;

export const ShiftTemplateSchema = z.object({
  id: z.guid(),
  name: z.string().min(1),
  code: z.string().min(1).max(10),
  type: ShiftTypeEnum,
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/),
  color: z.string(),
  breakMinutes: z.number().int().nonnegative(),
});
export type ShiftTemplate = z.infer<typeof ShiftTemplateSchema>;

export const CreateShiftTemplateRequestSchema = z.object({
  name: z.string().min(1).max(100),
  code: z.string().min(1).max(10),
  type: ShiftTypeEnum.default("morning"),
  startTime: ShiftTimeSchema,
  endTime: ShiftTimeSchema,
  color: z.string().max(32).default("#3b82f6"),
  breakMinutes: z.number().int().nonnegative().max(1440).default(30),
});
export type CreateShiftTemplateRequest = z.infer<
  typeof CreateShiftTemplateRequestSchema
>;

export const ShiftPatternStepSchema = z.object({
  id: z.guid().optional(),
  stepOrder: z.number().int().nonnegative(),
  shiftTemplateId: z.guid().nullable().optional(),
  isRest: z.boolean(),
  shiftCode: z.string().optional(),
  shiftName: z.string().optional(),
});
export type ShiftPatternStep = z.infer<typeof ShiftPatternStepSchema>;

export const ShiftPatternSchema = z.object({
  id: z.guid(),
  name: z.string().min(1),
  cycleDays: z.number().int().positive(),
  description: z.string().nullable().optional(),
  steps: z.array(ShiftPatternStepSchema).optional(),
});
export type ShiftPattern = z.infer<typeof ShiftPatternSchema>;

export const CreateShiftPatternRequestSchema = z.object({
  name: z.string().min(1).max(100),
  cycleDays: z.number().int().positive().max(SHIFT_PATTERN_MAX_CYCLE_DAYS),
  description: z.string().max(500).optional(),
  steps: z
    .array(
      z.object({
        stepOrder: z
          .number()
          .int()
          .nonnegative()
          .max(SHIFT_PATTERN_MAX_CYCLE_DAYS - 1),
        shiftTemplateId: z.guid().nullable().optional(),
        isRest: z.boolean().default(false),
      }),
    )
    .max(SHIFT_PATTERN_MAX_CYCLE_DAYS),
});
export type CreateShiftPatternRequest = z.infer<
  typeof CreateShiftPatternRequestSchema
>;

export const ShiftAssignmentSchema = z.object({
  id: z.guid(),
  employeeId: z.guid(),
  employeeName: z.string().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  shiftTemplateId: z.guid().nullable().optional(),
  shiftCode: z.string().optional(),
  shiftName: z.string().optional(),
  shiftType: z.string().optional(),
  startTime: z.string().optional(),
  endTime: z.string().optional(),
  color: z.string().optional(),
  /**
   * Minutes of the shift inside the statutory night window (22:00 to 06:00,
   * ET art. 36). Absent for a day off.
   */
  nightMinutes: z.number().int().nonnegative().optional(),
  status: z.string(),
  notes: z.string().nullable().optional(),
});
export type ShiftAssignment = z.infer<typeof ShiftAssignmentSchema>;

export const ShiftAssignmentStatusSchema = z.enum([
  "scheduled",
  "confirmed",
  "completed",
]);

/** Real calendar dates only: a bad date must not reach a date column. */
export const AssignShiftsRequestSchema = z.object({
  assignments: z
    .array(
      z.object({
        employeeId: z.guid(),
        date: z.iso.date(),
        shiftTemplateId: z.guid().nullable().optional(),
        status: ShiftAssignmentStatusSchema.optional(),
        notes: z.string().max(SHIFT_NOTES_MAX_LENGTH).optional(),
      }),
    )
    .max(ROSTER_MAX_ASSIGNMENTS),
});
export type AssignShiftsRequest = z.infer<typeof AssignShiftsRequestSchema>;

/** At most a quarter for at most 500 employees per request. */
export const GenerateRosterRequestSchema = z
  .object({
    patternId: z.guid(),
    anchorDate: z.iso.date(),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    employeeIds: z.array(z.guid()).min(1).max(ROSTER_MAX_EMPLOYEES),
  })
  .superRefine((value, ctx) => {
    if (value.endDate < value.startDate) {
      ctx.addIssue({
        code: "custom",
        path: ["endDate"],
        message: "endDate must be on or after startDate",
      });
    } else if (
      rosterPeriodDays(value.startDate, value.endDate) >
      ROSTER_GENERATE_MAX_DAYS
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["endDate"],
        message: `The period cannot exceed ${ROSTER_GENERATE_MAX_DAYS} days`,
      });
    }
  });
export type GenerateRosterRequest = z.infer<typeof GenerateRosterRequestSchema>;

export const ShiftSwapStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "cancelled",
]);

export const ListShiftSwapsQuerySchema = z.object({
  status: optionalFilter(ShiftSwapStatusSchema),
});
export type ListShiftSwapsQuery = z.infer<typeof ListShiftSwapsQuerySchema>;

/** Real calendar dates only: a bad date must not reach a date column. */
export const ShiftAssignmentsQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
  startDate: optionalFilter(z.iso.date()),
  endDate: optionalFilter(z.iso.date()),
});
export type ShiftAssignmentsQuery = z.infer<typeof ShiftAssignmentsQuerySchema>;

export const ShiftSwapSchema = z.object({
  id: z.guid(),
  requesterId: z.guid(),
  requesterName: z.string().optional(),
  targetEmployeeId: z.guid(),
  targetEmployeeName: z.string().optional(),
  requesterDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: ShiftSwapStatusSchema,
  reason: z.string().nullable().optional(),
  approverId: z.guid().nullable().optional(),
  decidedAt: z.string().nullable().optional(),
});
export type ShiftSwap = z.infer<typeof ShiftSwapSchema>;

export const CreateShiftSwapRequestSchema = z.object({
  targetEmployeeId: z.guid(),
  requesterDate: z.iso.date(),
  targetDate: z.iso.date(),
  reason: z.string().max(500).optional(),
});
export type CreateShiftSwapRequest = z.infer<
  typeof CreateShiftSwapRequestSchema
>;

export const DecideShiftSwapRequestSchema = z.object({
  status: z.enum(["approved", "rejected"]),
});
export type DecideShiftSwapRequest = z.infer<
  typeof DecideShiftSwapRequestSchema
>;
