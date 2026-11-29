import { z } from "zod";

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * TIM-010: a kiosk badge (card UID, QR payload, HID number). The kiosk looks
 * employees up by id, badge or email, so a badge can never contain "@" (the
 * character set excludes it) or be shaped like a UUID.
 */
export const BadgeIdSchema = z
  .string()
  .min(3, "Badge must have at least 3 characters")
  .max(64, "Badge cannot exceed 64 characters")
  .regex(
    /^[A-Za-z0-9._:-]+$/,
    "Badge may only contain letters, digits, '.', '_', ':' and '-'",
  )
  .refine((v) => !UUID_SHAPE.test(v), "Badge cannot look like an id");

export const SetEmployeeBadgeSchema = z
  .object({ badgeId: BadgeIdSchema })
  .strict();
export type SetEmployeeBadge = z.infer<typeof SetEmployeeBadgeSchema>;

export const EmployeeBadgeResponseSchema = z.object({
  badgeId: z.string().nullable(),
});
export type EmployeeBadgeResponse = z.infer<typeof EmployeeBadgeResponseSchema>;
