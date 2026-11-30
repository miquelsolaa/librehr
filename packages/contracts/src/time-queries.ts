import { z } from "zod";
import { optionalFilter } from "./common.js";

// Query strings of the time-tracking list routes (TIM-003, TIM-012).

export const TimeCorrectionStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
]);

export const ListTimeCorrectionsQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
  status: optionalFilter(TimeCorrectionStatusSchema),
});
export type ListTimeCorrectionsQuery = z.infer<
  typeof ListTimeCorrectionsQuerySchema
>;

export const TimeBankQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
});
export type TimeBankQuery = z.infer<typeof TimeBankQuerySchema>;
