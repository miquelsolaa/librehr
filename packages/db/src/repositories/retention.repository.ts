import type { Sql } from "postgres";
import {
  AUDIT_LOG_TIME_RECORD_FLOOR_DAYS,
  AUDIT_LOG_TIME_RECORD_PREFIXES,
} from "@librehr/core";
import type { TenantTx } from "../with-tenant.js";

/** A configured period (a `retention_policies` row). */
export interface RetentionPolicyRow {
  category: string;
  retentionDays: number;
  enforcementEnabled: boolean;
}

/**
 * Cutoffs of one retention run, from the core planner. A record is eligible
 * when its basis is strictly before the cutoff.
 */
export interface RetentionCountCutoffs {
  /** time_events.occurred_at */
  timeRecords: Date;
  /** employees.termination_date (local date, `YYYY-MM-DD`) */
  leaveRecords: string;
  /** audit_log.created_at */
  auditLog: Date;
  /** documents.deleted_at */
  deletedDocuments: Date;
  /**
   * documents.created_at: a soft-deleted document in one of
   * `statutoryDocumentCategories` created at or after this is held back.
   */
  statutoryDocuments: Date;
  statutoryDocumentCategories: readonly string[];
  /** notifications.created_at */
  notifications: Date;
  /** invitations.accepted_at, or expires_at when never accepted */
  invitations: Date;
}

/** Eligible row counts of one organization. Counts only, never content. */
export interface RetentionEligibleCounts {
  timeRecords: number;
  /** leave_requests plus leave_ledger rows of employees who left. */
  leaveRecords: number;
  auditLog: number;
  /** Soft-deleted documents past the grace and not held back. */
  deletedDocuments: number;
  /** Soft-deleted documents past the grace but held back (statutory). */
  statutoryDocumentsHeld: number;
  notifications: number;
  invitations: number;
}

/**
 * ADM-005 retention (issue #32). Every query is RLS-scoped through TenantTx
 * and also filters on the context's organization explicitly. The purge
 * methods call SECURITY DEFINER functions that only librehr_worker may
 * execute, and that re-check the organization's enforcement switch and
 * period in the database (migration 0053).
 */
export class RetentionRepository {
  async listPolicies(tx: TenantTx): Promise<RetentionPolicyRow[]> {
    return tx<RetentionPolicyRow[]>`
      SELECT category, retention_days AS "retentionDays",
             enforcement_enabled AS "enforcementEnabled"
      FROM retention_policies
      WHERE organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY category
    `;
  }

  /** Changes a reporting period and returns its previous override. */
  async setReportingPeriod(
    tx: TenantTx,
    data: { category: string; retentionDays: number; actorId: string },
  ): Promise<{ previousDays: number | null } | null> {
    const [row] = await tx<{ previousDays: number | null }[]>`
      INSERT INTO retention_policies (organization_id, category, retention_days, updated_by)
      VALUES (${tx.__tenantContext.organizationId}, ${data.category}, ${data.retentionDays}, ${data.actorId})
      ON CONFLICT (organization_id, category) DO UPDATE
        SET retention_days = EXCLUDED.retention_days,
            updated_by = EXCLUDED.updated_by,
            updated_at = now()
        WHERE NOT retention_policies.enforcement_enabled
      RETURNING old.retention_days AS "previousDays"
    `;
    return row ?? null;
  }

  async countEligible(
    tx: TenantTx,
    cutoffs: RetentionCountCutoffs,
  ): Promise<RetentionEligibleCounts> {
    const org = tx.__tenantContext.organizationId;
    const statutory = [...cutoffs.statutoryDocumentCategories];
    // The purge's four-year floor (0080), so the report counts what it deletes.
    const timeRecordPatterns = AUDIT_LOG_TIME_RECORD_PREFIXES.map(
      (p) => `${p}%`,
    );
    const rows = await tx<Record<keyof RetentionEligibleCounts, number>[]>`
      SELECT
        (SELECT count(*) FROM time_events
          WHERE organization_id = ${org}
            AND occurred_at < ${cutoffs.timeRecords})::int AS "timeRecords",
        ((SELECT count(*) FROM leave_requests lr
            JOIN employees e ON e.id = lr.employee_id
            WHERE lr.organization_id = ${org}
              AND e.termination_date < ${cutoffs.leaveRecords}::date)
          + (SELECT count(*) FROM leave_ledger ll
            JOIN employees e ON e.id = ll.employee_id
            WHERE ll.organization_id = ${org}
              AND e.termination_date < ${cutoffs.leaveRecords}::date)
        )::int AS "leaveRecords",
        (SELECT count(*) FROM audit_log
          WHERE organization_id = ${org}
            AND created_at < ${cutoffs.auditLog}
            AND NOT (action LIKE ANY(${timeRecordPatterns}::text[])
              AND created_at >= now() - make_interval(days => ${AUDIT_LOG_TIME_RECORD_FLOOR_DAYS}))
        )::int AS "auditLog",
        (SELECT count(*) FROM documents
          WHERE organization_id = ${org}
            AND deleted_at < ${cutoffs.deletedDocuments}
            AND NOT (category = ANY(${statutory}::text[])
              AND created_at >= ${cutoffs.statutoryDocuments})
        )::int AS "deletedDocuments",
        (SELECT count(*) FROM documents
          WHERE organization_id = ${org}
            AND deleted_at < ${cutoffs.deletedDocuments}
            AND category = ANY(${statutory}::text[])
            AND created_at >= ${cutoffs.statutoryDocuments}
        )::int AS "statutoryDocumentsHeld",
        (SELECT count(*) FROM notifications
          WHERE organization_id = ${org}
            AND created_at < ${cutoffs.notifications})::int AS "notifications",
        (SELECT count(*) FROM invitations
          WHERE organization_id = ${org}
            AND coalesce(accepted_at, expires_at) < ${cutoffs.invitations}
        )::int AS "invitations"
    `;
    const row = rows[0];
    if (!row) throw new Error("retention count returned no row");
    return row;
  }

  /**
   * Deletes the tenant's audit_log entries created before `cutoff`, keeping
   * the newest entry of each `keepActions` action. The database refuses it
   * unless the organization enabled audit_log enforcement and `cutoff` is
   * outside its configured period. Returns the number deleted.
   */
  async purgeAuditLog(
    tx: TenantTx,
    cutoff: Date,
    keepActions: readonly string[],
  ): Promise<number> {
    const rows = await tx<{ deleted: number }[]>`
      SELECT public.librehr_retention_purge_audit_log(
        ${cutoff}, ${[...keepActions]}::text[]
      ) AS deleted
    `;
    return rows[0]?.deleted ?? 0;
  }
}

/**
 * Instance-wide sweep of password reset links older than `olderThanDays`
 * (the 30-day retention of migration 0040). password_reset_tokens is a global
 * table without RLS, so this takes a plain connection, not a TenantTx.
 * Returns the number of rows deleted.
 */
export async function sweepPasswordResetTokens(
  sql: Sql,
  olderThanDays: number,
): Promise<number> {
  if (!Number.isInteger(olderThanDays) || olderThanDays < 1) {
    throw new RangeError("olderThanDays must be a positive integer");
  }
  // TEN-1 (D-10): the sweep runs in the function (migration 0058).
  const [result] = await sql<{ deleted: number }[]>`
    SELECT public.librehr_sweep_password_reset_tokens(${olderThanDays}::int) AS deleted`;
  return result?.deleted ?? 0;
}

/**
 * Delete email verification links older than `olderThanDays` (migration 0043,
 * COMPLIANCE.md section 5). The API also sweeps on each new request; this
 * covers instances where nobody requests a verification (PRIV-5).
 */
export async function sweepEmailVerificationTokens(
  sql: Sql,
  olderThanDays: number,
): Promise<number> {
  if (!Number.isInteger(olderThanDays) || olderThanDays < 1) {
    throw new RangeError("olderThanDays must be a positive integer");
  }
  // TEN-1 (D-10): the sweep runs in the function (migration 0058).
  const [result] = await sql<{ deleted: number }[]>`
    SELECT public.librehr_sweep_email_verification_tokens(${olderThanDays}::int) AS deleted`;
  return result?.deleted ?? 0;
}

/** Delete login email change links once they expire, regardless of use. */
export async function sweepExpiredLoginEmailChanges(sql: Sql): Promise<number> {
  const [result] = await sql<{ deleted: number }[]>`
    SELECT public.librehr_sweep_expired_login_email_changes() AS deleted
  `;
  return result?.deleted ?? 0;
}
