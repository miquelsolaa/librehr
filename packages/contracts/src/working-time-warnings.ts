import { z } from "zod";
import { ShiftSwapSchema } from "./shifts.js";

/** Most warnings one roster change returns; `warningCount` has the total. */
export const ROSTER_WARNINGS_MAX = 200;

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * TIM-005: a working-time limit a roster change breaks. Never blocking: the
 * change is saved and the person rostering is told.
 *
 * - `minimum_rest`: the shift on `date` starts less than `requiredMinutes`
 *   after the shift on `previousDate` ends (the employee's schedule sets the
 *   rest, else the organization's working-time policy, 12 h by default,
 *   ET art. 34.3).
 * - `maximum_daily_hours`: the shift on `date` is over the daily maximum.
 * - `maximum_weekly_hours`: the ISO week starting on `date` (a Monday) is
 *   over the weekly maximum.
 * - `maximum_annual_hours` (instead of the weekly one when the organization
 *   averages weekly hours over the year): the calendar year starting on
 *   `date` (1 January) is over the weekly maximum x days in the year / 7.
 */
export const RosterWarningSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("minimum_rest"),
    employeeId: z.guid(),
    date: IsoDate,
    previousDate: IsoDate,
    restMinutes: z.number().int().nonnegative(),
    requiredMinutes: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("maximum_daily_hours"),
    employeeId: z.guid(),
    date: IsoDate,
    workedMinutes: z.number().int().nonnegative(),
    limitMinutes: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("maximum_weekly_hours"),
    employeeId: z.guid(),
    date: IsoDate,
    workedMinutes: z.number().int().nonnegative(),
    limitMinutes: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("maximum_annual_hours"),
    employeeId: z.guid(),
    date: IsoDate,
    workedMinutes: z.number().int().nonnegative(),
    limitMinutes: z.number().int().nonnegative(),
  }),
]);
export type RosterWarning = z.infer<typeof RosterWarningSchema>;

const warningFields = {
  /** At most {@link ROSTER_WARNINGS_MAX}, by employee and date. */
  warnings: z.array(RosterWarningSchema),
  /** Every warning found, also those left out of `warnings`. */
  warningCount: z.number().int().nonnegative(),
};

export const AssignShiftsResponseSchema = z.object({
  success: z.boolean(),
  count: z.number().int().nonnegative(),
  ...warningFields,
});
export type AssignShiftsResponse = z.infer<typeof AssignShiftsResponseSchema>;

export const GenerateRosterResponseSchema = z.object({
  count: z.number().int().nonnegative(),
  daysGenerated: z.number().int().nonnegative(),
  ...warningFields,
});
export type GenerateRosterResponse = z.infer<
  typeof GenerateRosterResponseSchema
>;

/** A decided swap; an approval also reports the rosters it changed. */
export const DecideShiftSwapResponseSchema =
  ShiftSwapSchema.extend(warningFields);
export type DecideShiftSwapResponse = z.infer<
  typeof DecideShiftSwapResponseSchema
>;
