import { z } from "zod";

/**
 * LEA-009: the caller's secret calendar subscription URL, as its owner sees
 * it. The URL itself is shown only once, when it is created.
 */
export const CalendarSubscriptionSchema = z.object({
  active: z.boolean(),
  createdAt: z.string().datetime().nullable(),
  lastUsedAt: z.string().datetime().nullable(),
});
export type CalendarSubscription = z.infer<typeof CalendarSubscriptionSchema>;

/**
 * A newly created subscription. `path` is the feed's path on the API (the
 * secret is part of it); clients make it absolute with the API's origin.
 * Creating a new one revokes the previous URL.
 */
export const CreatedCalendarSubscriptionSchema = z.object({
  path: z
    .string()
    .regex(/^\/v1\/calendar\/subscription\/lhrcal_[\w-]{43}\.ics$/),
  createdAt: z.string().datetime(),
});
export type CreatedCalendarSubscription = z.infer<
  typeof CreatedCalendarSubscriptionSchema
>;

/** The `:file` of a feed URL: the secret token plus `.ics`. */
export const CalendarFeedFileParamSchema = z.object({
  file: z.string().regex(/^lhrcal_[\w-]{43}\.ics$/),
});
