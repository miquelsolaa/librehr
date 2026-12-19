import { z } from "zod";
import { optionalFilter } from "./common.js";

/** Position of one audit entry in the newest-first order (created_at, id). */
export interface AuditCursorPosition {
  /** UTC instant with microseconds, as stored: `2026-01-31T10:00:00.123456Z`. */
  createdAt: string;
  id: string;
}

const CURSOR_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/**
 * Opaque cursor of an audit entry. Clients pass back the `cursor` of the last
 * row they received and never build one themselves.
 *
 * @example
 * encodeAuditCursor({ createdAt: "2026-01-31T10:00:00.123456Z", id });
 */
export function encodeAuditCursor(position: AuditCursorPosition): string {
  return btoa(`${position.createdAt}|${position.id}`)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** The position a cursor names, or null when it is not one of ours. */
export function decodeAuditCursor(cursor: string): AuditCursorPosition | null {
  if (!BASE64URL.test(cursor)) return null;
  let text: string;
  try {
    text = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return null;
  }
  const [createdAt, id, ...rest] = text.split("|");
  if (createdAt === undefined || id === undefined || rest.length > 0) {
    return null;
  }
  if (!CURSOR_INSTANT.test(createdAt) || Number.isNaN(Date.parse(createdAt))) {
    return null;
  }
  if (!z.guid().safeParse(id).success) return null;
  return { createdAt, id };
}

const AuditCursorSchema = z
  .string()
  .max(200)
  .transform((value, ctx) => {
    const position = decodeAuditCursor(value);
    if (!position) {
      ctx.addIssue({ code: "custom", message: "Invalid cursor" });
      return z.NEVER;
    }
    return position;
  });

const auditFilters = {
  resourceType: optionalFilter(z.string().max(100)),
  resourceId: optionalFilter(z.string().max(200)),
  actorId: optionalFilter(z.guid()),
  /** First day included, a calendar date in the organization's time zone. */
  from: optionalFilter(z.string().date()),
  /** Last day included, a calendar date in the organization's time zone. */
  to: optionalFilter(z.string().date()),
};

function refineAuditRange(
  value: { from?: string | undefined; to?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.from && value.to && value.to < value.from) {
    ctx.addIssue({
      code: "custom",
      path: ["to"],
      message: "to must be on or after from",
    });
  }
}

/** Largest page of GET /v1/audit. */
export const AUDIT_LOG_MAX_PAGE_SIZE = 100;

/**
 * GET /v1/audit (ADM-002): filters, a page size (default 50, at most 100)
 * and the `cursor` of the last row of the previous page.
 */
export const ListAuditLogQuerySchema = z
  .object({
    ...auditFilters,
    limit: optionalFilter(z.coerce.number().int().min(1)),
    cursor: optionalFilter(AuditCursorSchema),
  })
  .superRefine(refineAuditRange);
export type ListAuditLogQuery = z.infer<typeof ListAuditLogQuerySchema>;

/**
 * GET /v1/audit/export (ADM-002): the same filters. The export always covers
 * every entry they match, so it takes no page size or cursor.
 */
export const ExportAuditLogQuerySchema = z
  .object(auditFilters)
  .superRefine(refineAuditRange);
export type ExportAuditLogQuery = z.infer<typeof ExportAuditLogQuerySchema>;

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
  /** Pass as `cursor` to read the entries older than this one. */
  cursor: z.string(),
});
export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

export const AuditLogListResponseSchema = z.array(AuditLogEntrySchema);
export type AuditLogListResponse = z.infer<typeof AuditLogListResponseSchema>;

/** Kinds of break the ADM-002 audit-chain verifier reports. */
export const AuditChainProblemKindSchema = z.enum([
  "broken_link",
  "purged_row_present",
  "missing_row",
  "row_mismatch",
  "unlinked_row",
  "tail_rewound",
]);

/** Result of the newest daily audit-log chain verification run. */
export const AuditChainVerificationSchema = z.object({
  /** Calendar day the run was scheduled for. */
  runDate: z.string().date(),
  /** When the run recorded its result. */
  verifiedAt: z.string().datetime(),
  status: z.enum(["verified", "tampered"]),
  linksChecked: z.number().int().min(0),
  problemCount: z.number().int().min(0),
  /** Problem counts per kind; never entry contents. */
  problems: z.partialRecord(AuditChainProblemKindSchema, z.number().int()),
});
export type AuditChainVerification = z.infer<
  typeof AuditChainVerificationSchema
>;

/**
 * GET /v1/audit/chain-status (ADM-002): the newest verification of the
 * organization's audit-log hash chain, or null before the first run.
 */
export const AuditChainStatusResponseSchema = z.object({
  lastRun: AuditChainVerificationSchema.nullable(),
});
export type AuditChainStatusResponse = z.infer<
  typeof AuditChainStatusResponseSchema
>;
