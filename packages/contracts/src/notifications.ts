import { z } from "zod";

export const ListNotificationsQuerySchema = z.object({
  limit: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(1).max(100).default(30),
  ),
});
export type ListNotificationsQuery = z.infer<
  typeof ListNotificationsQuerySchema
>;

export const NotificationItemSchema = z.object({
  id: z.guid(),
  title: z.string(),
  body: z.string(),
  category: z.string(),
  link: z.string().nullable().optional(),
  read: z.boolean(),
  createdAt: z.string().datetime(),
});
export type NotificationItem = z.infer<typeof NotificationItemSchema>;

export const NotificationListResponseSchema = z.object({
  items: z.array(NotificationItemSchema),
  unreadCount: z.number().int(),
});
export type NotificationListResponse = z.infer<
  typeof NotificationListResponseSchema
>;
