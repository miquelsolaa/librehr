import { z } from "zod";

/**
 * AUTH-002: one of the signed-in user's active sessions. No token, address or
 * user agent is returned: the list lets the user recognise and end a session,
 * and nothing more.
 */
export const UserSessionSchema = z.object({
  id: z.guid(),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  /** True for the session making this request; revoking it signs the user out. */
  isCurrent: z.boolean(),
});
export type UserSession = z.infer<typeof UserSessionSchema>;

export const ListSessionsResponseSchema = z.object({
  items: z.array(UserSessionSchema),
});
export type ListSessionsResponse = z.infer<typeof ListSessionsResponseSchema>;

/** AUTH-002 "sign out everywhere": how many other sessions were ended. */
export const RevokeOtherSessionsResponseSchema = z.object({
  revoked: z.number().int().min(0),
});
export type RevokeOtherSessionsResponse = z.infer<
  typeof RevokeOtherSessionsResponseSchema
>;
