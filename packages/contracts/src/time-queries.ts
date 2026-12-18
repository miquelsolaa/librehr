import { z } from "zod";
import { optionalFilter } from "./common.js";

// Query strings of the time-tracking list routes (TIM-003, TIM-012).

export const TimeCorrectionStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
]);

/** Most corrections one `GET /time/corrections` call returns. */
export const TIME_CORRECTIONS_MAX_PAGE_SIZE = 100;

export const ListTimeCorrectionsQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
  status: optionalFilter(TimeCorrectionStatusSchema),
  /** 1-based page, newest first. Defaults to the first. */
  page: optionalFilter(z.coerce.number().int().min(1)),
  /** Corrections per page, at most and by default 100. */
  pageSize: optionalFilter(
    z.coerce.number().int().min(1).max(TIME_CORRECTIONS_MAX_PAGE_SIZE),
  ),
});
export type ListTimeCorrectionsQuery = z.infer<
  typeof ListTimeCorrectionsQuerySchema
>;

export const TimeBankQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
});
export type TimeBankQuery = z.infer<typeof TimeBankQuerySchema>;
