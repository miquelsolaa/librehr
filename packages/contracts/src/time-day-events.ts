import { z } from "zod";

/**
 * TIM-003: the caller's own punches on one local day, so a correction can
 * name the punch it replaces (`refEventId`). `date` is a calendar day in the
 * employee's business time zone (location, else organization).
 */
export const DayTimeEventsQuerySchema = z.object({
  date: z.string().date(),
});
export type DayTimeEventsQuery = z.infer<typeof DayTimeEventsQuerySchema>;

export const DayTimeEventSchema = z.object({
  /** Id to send as `refEventId` when correcting this punch. */
  id: z.guid(),
  /** Effective type, after earlier corrections. */
  eventType: z.enum(["clock_in", "clock_out", "break_start", "break_end"]),
  occurredAt: z.string().datetime(),
  source: z.enum(["web", "mobile", "kiosk", "manual", "import"]),
  /** True when this punch already replaces an earlier one. */
  corrected: z.boolean(),
});
export type DayTimeEvent = z.infer<typeof DayTimeEventSchema>;

/**
 * The day's effective punches in time order: each corrected punch appears
 * once, with its latest approved value.
 */
export const DayTimeEventsResponseSchema = z.object({
  date: z.string().date(),
  timeZone: z.string(),
  events: z.array(DayTimeEventSchema),
});
export type DayTimeEventsResponse = z.infer<typeof DayTimeEventsResponseSchema>;

/**
 * Problem code of a clock action that is invalid for the employee's current
 * clock status (TIM-001, TIM-010), such as a clock-in while on a break. The
 * 409 problem carries `currentStatus` so a client can explain it.
 */
export const INVALID_CLOCK_TRANSITION = "INVALID_CLOCK_TRANSITION";
