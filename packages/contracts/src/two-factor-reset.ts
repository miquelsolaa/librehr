import { z } from "zod";

/**
 * AUTH-003: what an administrator's reset of a member's lost second factor
 * ended (POST /v1/employees/:id/two-factor/reset).
 */
export const TwoFactorResetResponseSchema = z.object({
  sessionsRevoked: z.number().int().min(0),
  tokensRevoked: z.number().int().min(0),
});
export type TwoFactorResetResponse = z.infer<
  typeof TwoFactorResetResponseSchema
>;
