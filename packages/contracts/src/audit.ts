import { z } from "zod";
import { optionalFilter } from "./common.js";

export const ListAuditLogQuerySchema = z.object({
  resourceType: optionalFilter(z.string().max(100)),
  resourceId: optionalFilter(z.string().max(200)),
  actorId: optionalFilter(z.guid()),
  limit: optionalFilter(z.coerce.number().int().min(1)),
});
export type ListAuditLogQuery = z.infer<typeof ListAuditLogQuerySchema>;
