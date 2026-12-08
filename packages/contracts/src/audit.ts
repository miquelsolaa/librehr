import { z } from "zod";
import { optionalFilter } from "./common.js";

export const ListAuditLogQuerySchema = z.object({
  resourceType: optionalFilter(z.string().max(100)),
  resourceId: optionalFilter(z.string().max(200)),
  actorId: optionalFilter(z.guid()),
  limit: optionalFilter(z.coerce.number().int().min(1)),
});
export type ListAuditLogQuery = z.infer<typeof ListAuditLogQuerySchema>;

/** One row of the organization's audit log, newest first (ADM-002). */
export const AuditLogEntrySchema = z.object({
  id: z.guid(),
  organizationId: z.guid(),
  actorId: z.guid().nullable(),
  action: z.string(),
  resourceType: z.string(),
  resourceId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string().datetime(),
});
export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

export const AuditLogListResponseSchema = z.array(AuditLogEntrySchema);
export type AuditLogListResponse = z.infer<typeof AuditLogListResponseSchema>;
