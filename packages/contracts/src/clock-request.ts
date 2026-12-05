import { z } from "zod";
import { storableText } from "./common.js";

/** The cached account that owns a web clock action. */
export const ClockActionActorSchema = z
  .object({
    userId: z.guid(),
    organizationId: z.guid(),
  })
  .strict();
export type ClockActionActor = z.infer<typeof ClockActionActorSchema>;

/**
 * Direct clock request. The event source is set by the server from the route,
 * never from the body, and `occurredAt`, when given, must be within the
 * server's clock tolerance; older punches go through a correction (TIM-003).
 * A request with `occurredAt` is idempotent: replaying the same type and
 * instant answers 200 with the stored event instead of 201 with a new one,
 * even after the clock tolerance window, so an offline queue can resend a
 * punch whose response it never saw.
 * Strict, so a client that sends `source` is told so instead of being
 * silently ignored.
 */
export const ClockRequestSchema = z
  .object({
    eventType: z.enum(["clock_in", "clock_out", "break_start", "break_end"]),
    occurredAt: z.string().datetime().optional(),
    expectedActor: ClockActionActorSchema.optional(),
    notes: storableText(z.string().max(500)).optional(),
  })
  .strict();
export type ClockRequest = z.infer<typeof ClockRequestSchema>;
