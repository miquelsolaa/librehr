import type { TransactionSql } from "postgres";
import type { TenantTx } from "../with-tenant.js";

/** Acquire audit chain locks in a common order before a multi-tenant write. */
export async function lockAuditOrganizations(
  tx: TransactionSql,
  organizationIds: readonly string[],
): Promise<void> {
  // UUID text returned by Postgres is canonical; normalize callers as well.
  for (const id of [
    ...new Set(organizationIds.map((value) => value.toLowerCase())),
  ].sort()) {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('librehr-audit:' || ${id}::uuid::text, 0))`;
  }
}

export interface AuditLogRow {
  id: string;
  organizationId: string;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

export interface LogAuditEntryData {
  actorId?: string | null | undefined;
  action: string;
  resourceType: string;
  resourceId?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface AuditLogFilters {
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  actorId?: string | undefined;
  /** First and last calendar day included, in the organization's time zone. */
  from?: string | undefined;
  to?: string | undefined;
}

export interface ListAuditLogFilters extends AuditLogFilters {
  limit?: number | undefined;
  /** Keyset position: only entries older than it are returned. */
  before?: { createdAt: string; id: string } | undefined;
}

/** A listed row, with its stored instant at full (microsecond) precision. */
export interface AuditLogPageRow extends AuditLogRow {
  createdAtExact: string;
}

function parseMetadata(val: unknown): Record<string, unknown> | null {
  if (!val) return null;
  if (typeof val === "string") {
    try {
      return JSON.parse(val) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return val as Record<string, unknown>;
}

export class AuditRepository {
  async log(tx: TenantTx, data: LogAuditEntryData): Promise<AuditLogRow> {
    const rows = await tx<AuditLogRow[]>`
      INSERT INTO audit_log (
        actor_id, action, resource_type, resource_id, metadata
      ) VALUES (
        ${data.actorId ?? null},
        ${data.action},
        ${data.resourceType},
        ${data.resourceId ?? null},
        ${data.metadata ? tx.json(data.metadata as never) : null}
      )
      RETURNING id, organization_id as "organizationId", actor_id as "actorId",
                action, resource_type as "resourceType", resource_id as "resourceId",
                metadata, created_at as "createdAt"
    `;
    const row = rows[0];
    // ADM-002: no entry, no action. Throwing aborts the caller's transaction,
    // so nothing audited can commit without its audit row.
    if (!row) throw new Error("Audit log entry was not written");
    return {
      ...row,
      metadata: parseMetadata(row.metadata),
    };
  }

  /**
   * Writes an entry in another organization than the transaction's tenant,
   * for actions that span organizations (revoking a user's tokens in all of
   * them, issue #35). app.current_org is switched to `organizationId` for
   * this insert only, as migration 0025 does, and set back to the
   * transaction's own organization afterwards; the row also names the
   * organization explicitly, so RLS WITH CHECK must agree with it.
   */
  async logInOrganization(
    tx: TenantTx,
    organizationId: string,
    data: LogAuditEntryData,
  ): Promise<void> {
    await tx`SELECT set_config('app.current_org', ${organizationId}, true)`;
    await tx`
      INSERT INTO audit_log (
        organization_id, actor_id, action, resource_type, resource_id, metadata
      ) VALUES (
        ${organizationId},
        ${data.actorId ?? null},
        ${data.action},
        ${data.resourceType},
        ${data.resourceId ?? null},
        ${data.metadata ? tx.json(data.metadata as never) : null}
      )
    `;
    // No try/finally: a failed insert aborts the whole transaction, so there
    // is nothing left to restore and a query here would hide the error.
    await tx`SELECT set_config('app.current_org', ${tx.__tenantContext.organizationId}, true)`;
  }

  /**
   * Newest entry of the current tenant with this action, if any. Newest
   * means highest chain position: entries of one transaction share
   * created_at (now()), and the chain order is the commit order. An entry
   * of the caller's own transaction, not linked yet, sorts last.
   */
  async latestByAction(
    tx: TenantTx,
    action: string,
  ): Promise<AuditLogRow | null> {
    const rows = await tx<AuditLogRow[]>`
      SELECT id, organization_id as "organizationId", actor_id as "actorId",
             action, resource_type as "resourceType", resource_id as "resourceId",
             metadata, created_at as "createdAt"
      FROM audit_log
      WHERE organization_id = ${tx.__tenantContext.organizationId}
        AND action = ${action}
      ORDER BY chain_seq DESC NULLS LAST, created_at DESC, id DESC
      LIMIT 1
    `;
    const row = rows[0];
    return row ? { ...row, metadata: parseMetadata(row.metadata) } : null;
  }

  /**
   * Entries whose subject is the given employee record or user account
   * (GDPR art. 15 export): the employee or user itself, the employee's
   * timesheet or time bank (including inspector access to them), and
   * entries whose ids name the employee as their subject (`employeeId`,
   * either side of a shift swap, or one of the `employeeIds` an inspector
   * read returned), such as document downloads, time corrections and
   * checklists. Free-text details are never searched.
   */
  async listAboutSubject(
    tx: TenantTx,
    subject: { employeeId: string; userId: string | null },
  ): Promise<AuditLogRow[]> {
    const rows = await tx<AuditLogRow[]>`
      SELECT id, organization_id as "organizationId", actor_id as "actorId",
             action, resource_type as "resourceType", resource_id as "resourceId",
             metadata, created_at as "createdAt"
      FROM audit_log
      WHERE organization_id = ${tx.__tenantContext.organizationId}
        AND (
          (resource_type IN ('employee', 'timesheet', 'time_bank')
            AND resource_id = ${subject.employeeId})
          OR (${subject.userId}::uuid IS NOT NULL
              AND resource_type = 'user' AND resource_id = ${subject.userId})
          OR metadata->>'employeeId' = ${subject.employeeId}
          OR metadata->>'requesterId' = ${subject.employeeId}
          OR metadata->>'targetEmployeeId' = ${subject.employeeId}
          OR metadata->'employeeIds' @> jsonb_build_array(${subject.employeeId}::text)
        )
      ORDER BY created_at ASC, id ASC
    `;
    return rows.map((r) => ({
      ...r,
      metadata: parseMetadata(r.metadata),
    }));
  }

  /** The filters shared by list and count, as a WHERE fragment. */
  private where(tx: TenantTx, filters: AuditLogFilters) {
    const org = tx.__tenantContext.organizationId;
    // from/to are calendar days of the organization, never UTC midnights.
    const zone = tx`(SELECT timezone FROM organizations WHERE id = ${org})`;
    return tx`
      organization_id = ${org}
      AND (${filters.resourceType ?? null}::text IS NULL OR resource_type = ${filters.resourceType ?? null})
      AND (${filters.resourceId ?? null}::text IS NULL OR resource_id = ${filters.resourceId ?? null})
      AND (${filters.actorId ?? null}::uuid IS NULL OR actor_id = ${filters.actorId ?? null})
      AND (${filters.from ?? null}::date IS NULL
           OR created_at >= (${filters.from ?? null}::date)::timestamp AT TIME ZONE ${zone})
      AND (${filters.to ?? null}::date IS NULL
           OR created_at < (${filters.to ?? null}::date + 1)::timestamp AT TIME ZONE ${zone})
    `;
  }

  /** How many entries of the current tenant match the filters. */
  async count(tx: TenantTx, filters: AuditLogFilters = {}): Promise<number> {
    const rows = await tx<{ count: string }[]>`
      SELECT COUNT(*)::text as count FROM audit_log
      WHERE ${this.where(tx, filters)}
    `;
    return Number(rows[0]?.count ?? 0);
  }

  /**
   * One page, newest first by (created_at, id). `before` continues after the
   * last row of the previous page; `maxLimit` is 100 unless a server-side
   * reader (the export) asks for bigger pages.
   */
  async list(
    tx: TenantTx,
    filters: ListAuditLogFilters = {},
    maxLimit = 100,
  ): Promise<AuditLogPageRow[]> {
    const limit = Math.min(maxLimit, Math.max(1, filters.limit ?? 50));
    const before = filters.before;

    const rows = await tx<AuditLogPageRow[]>`
      SELECT id, organization_id as "organizationId", actor_id as "actorId",
             action, resource_type as "resourceType", resource_id as "resourceId",
             metadata, created_at as "createdAt",
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "createdAtExact"
      FROM audit_log
      WHERE ${this.where(tx, filters)}
        ${before ? tx`AND (created_at, id) < (${before.createdAt}::timestamptz, ${before.id}::uuid)` : tx``}
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit}
    `;
    return rows.map((r) => ({
      ...r,
      metadata: parseMetadata(r.metadata),
    }));
  }
}
