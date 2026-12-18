import type { AuditRepository, TenantTx } from "@librehr/db";

/** The caller fields an inspector access entry needs. */
export interface InspectorCaller {
  id: string;
  role: string;
}

/** What an inspector read: ids, periods, filters and counts only. */
export interface InspectorRead {
  /** `inspector.<what>_access`, e.g. `inspector.time_bank_access`. */
  action: `inspector.${string}`;
  resourceType: string;
  resourceId?: string | null | undefined;
  metadata?: Record<string, string | number | boolean | null> | undefined;
}

/**
 * TIM-008 full access logging: writes one `inspector.*` audit entry when the
 * caller is an auditor (labour inspector) reading other people's records.
 * Every read route an auditor can reach calls this, inside the transaction
 * that reads, so the entry commits only with a successful read. Metadata
 * holds ids, periods, filters and counts, never names, emails or free text;
 * `actorId` identifies the auditor.
 *
 * @example
 * await logInspectorRead(auditRepo, tx, user, {
 *   action: "inspector.time_bank_access",
 *   resourceType: "time_bank",
 *   resourceId: employeeId,
 * });
 */
export async function logInspectorRead(
  auditRepo: AuditRepository,
  tx: TenantTx,
  caller: InspectorCaller,
  read: InspectorRead,
): Promise<void> {
  if (caller.role !== "auditor") return;
  await auditRepo.log(tx, {
    actorId: caller.id,
    action: read.action,
    resourceType: read.resourceType,
    resourceId: read.resourceId ?? null,
    ...(read.metadata ? { metadata: read.metadata } : {}),
  });
}
