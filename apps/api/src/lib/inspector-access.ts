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
  /**
   * Employees whose records the read returned, for reads without an employee
   * filter: stored as `employeeIds` (distinct, sorted, at most
   * {@link INSPECTOR_SUBJECT_IDS_MAX}) so the entry names the people
   * concerned and a GDPR art. 15 export finds it.
   */
  subjectEmployeeIds?: Iterable<string> | undefined;
}

/** Most employee ids one inspector entry lists; beyond it `employeeIdsTruncated`. */
export const INSPECTOR_SUBJECT_IDS_MAX = 500;

function subjectMetadata(ids: Iterable<string>): Record<string, unknown> {
  const distinct = [...new Set(ids)].sort();
  return {
    employeeIds: distinct.slice(0, INSPECTOR_SUBJECT_IDS_MAX),
    employeeIdsTruncated: distinct.length > INSPECTOR_SUBJECT_IDS_MAX,
  };
}

/**
 * TIM-008 full access logging: writes one `inspector.*` audit entry when the
 * caller is an auditor (labour inspector) reading other people's records.
 * Every read route an auditor can reach calls this, inside the transaction
 * that reads, so the entry commits only with a successful read. Metadata
 * holds ids, periods, filters and counts, never names, emails or free text;
 * `actorId` identifies the auditor. Returns whether an entry was written.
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
): Promise<boolean> {
  if (caller.role !== "auditor") return false;
  const metadata = {
    ...read.metadata,
    ...(read.subjectEmployeeIds
      ? subjectMetadata(read.subjectEmployeeIds)
      : {}),
  };
  await auditRepo.log(tx, {
    actorId: caller.id,
    action: read.action,
    resourceType: read.resourceType,
    resourceId: read.resourceId ?? null,
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  });
  return true;
}
