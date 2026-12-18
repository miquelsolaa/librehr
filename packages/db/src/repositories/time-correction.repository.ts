import type { TenantTx } from "../with-tenant.js";

export interface TimeCorrectionRow {
  id: string;
  organizationId: string;
  employeeId: string;
  employeeName?: string | undefined;
  refEventId: string | null;
  proposedEventType: string;
  proposedOccurredAt: Date;
  reason: string;
  status: string; // pending, approved, rejected
  approverId: string | null;
  approverName?: string | null | undefined;
  decidedAt: Date | null;
  decisionReason: string | null;
  createdEventId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class TimeCorrectionRepository {
  /**
   * Creates a correction request unless the same one is already pending or
   * approved (same employee, type, proposed time and referenced event). A
   * client replaying a request whose response it never saw, such as an
   * offline punch (TIM-001), gets the stored request back instead of asking
   * the approver twice. A rejected request can be proposed again.
   */
  async createOnce(
    tx: TenantTx,
    data: Parameters<TimeCorrectionRepository["create"]>[1],
  ): Promise<{ correction: TimeCorrectionRow; created: boolean }> {
    const lockKey = `time_correction:${data.employeeId}`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    const existing = await tx<TimeCorrectionRow[]>`
      SELECT id, organization_id as "organizationId", employee_id as "employeeId",
             ref_event_id as "refEventId", proposed_event_type as "proposedEventType",
             proposed_occurred_at as "proposedOccurredAt", reason, status,
             approver_id as "approverId", decided_at as "decidedAt",
             decision_reason as "decisionReason", created_event_id as "createdEventId",
             created_at as "createdAt", updated_at as "updatedAt"
      FROM time_corrections
      WHERE employee_id = ${data.employeeId}
        AND proposed_event_type = ${data.proposedEventType}
        AND proposed_occurred_at = ${data.proposedOccurredAt}
        AND ref_event_id IS NOT DISTINCT FROM ${data.refEventId ?? null}::uuid
        AND status IN ('pending', 'approved')
      ORDER BY created_at
      LIMIT 1
    `;
    if (existing[0]) return { correction: existing[0], created: false };
    return { correction: await this.create(tx, data), created: true };
  }

  async create(
    tx: TenantTx,
    data: {
      employeeId: string;
      refEventId?: string | null | undefined;
      proposedEventType: string;
      proposedOccurredAt: Date;
      reason: string;
    },
  ): Promise<TimeCorrectionRow> {
    const rows = await tx<TimeCorrectionRow[]>`
      INSERT INTO time_corrections (
        employee_id, ref_event_id, proposed_event_type,
        proposed_occurred_at, reason, status
      ) VALUES (
        ${data.employeeId},
        ${data.refEventId ?? null},
        ${data.proposedEventType},
        ${data.proposedOccurredAt},
        ${data.reason},
        'pending'
      )
      RETURNING id, organization_id as "organizationId", employee_id as "employeeId",
                ref_event_id as "refEventId", proposed_event_type as "proposedEventType",
                proposed_occurred_at as "proposedOccurredAt", reason, status,
                approver_id as "approverId", decided_at as "decidedAt",
                decision_reason as "decisionReason", created_event_id as "createdEventId",
                created_at as "createdAt", updated_at as "updatedAt"
    `;
    return rows[0]!;
  }

  async list(
    tx: TenantTx,
    filters: {
      employeeId?: string | undefined;
      status?: string | undefined;
      /** Scope: only these employees' corrections. Omitted means everyone. */
      employeeIds?: readonly string[] | undefined;
      /** One page, newest first; omitted returns every matching row. */
      page?: { limit: number; offset: number } | undefined;
    } = {},
  ): Promise<TimeCorrectionRow[]> {
    return tx<TimeCorrectionRow[]>`
      SELECT c.id, c.organization_id as "organizationId", c.employee_id as "employeeId",
             CONCAT(e.first_name, ' ', e.last_name) as "employeeName",
             c.ref_event_id as "refEventId", c.proposed_event_type as "proposedEventType",
             c.proposed_occurred_at as "proposedOccurredAt", c.reason, c.status,
             c.approver_id as "approverId",
             CONCAT(a.first_name, ' ', a.last_name) as "approverName",
             c.decided_at as "decidedAt", c.decision_reason as "decisionReason",
             c.created_event_id as "createdEventId",
             c.created_at as "createdAt", c.updated_at as "updatedAt"
      FROM time_corrections c
      JOIN employees e ON e.id = c.employee_id
      LEFT JOIN employees a ON a.id = c.approver_id
      WHERE (${filters.employeeId ?? null}::uuid IS NULL OR c.employee_id = ${filters.employeeId ?? null})
        AND (${filters.status ?? null}::text IS NULL OR c.status = ${filters.status ?? null})
        AND c.organization_id = ${tx.__tenantContext.organizationId}
        ${filters.employeeIds ? tx`AND c.employee_id = ANY(${[...filters.employeeIds]}::uuid[])` : tx``}
      ORDER BY c.created_at DESC, c.id DESC
      ${filters.page ? tx`LIMIT ${filters.page.limit} OFFSET ${filters.page.offset}` : tx``}
    `;
  }

  async findById(tx: TenantTx, id: string): Promise<TimeCorrectionRow | null> {
    const rows = await tx<TimeCorrectionRow[]>`
      SELECT c.id, c.organization_id as "organizationId", c.employee_id as "employeeId",
             CONCAT(e.first_name, ' ', e.last_name) as "employeeName",
             c.ref_event_id as "refEventId", c.proposed_event_type as "proposedEventType",
             c.proposed_occurred_at as "proposedOccurredAt", c.reason, c.status,
             c.approver_id as "approverId",
             CONCAT(a.first_name, ' ', a.last_name) as "approverName",
             c.decided_at as "decidedAt", c.decision_reason as "decisionReason",
             c.created_event_id as "createdEventId",
             c.created_at as "createdAt", c.updated_at as "updatedAt"
      FROM time_corrections c
      JOIN employees e ON e.id = c.employee_id
      LEFT JOIN employees a ON a.id = c.approver_id
      WHERE c.id = ${id} AND c.organization_id = ${tx.__tenantContext.organizationId}
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  /**
   * Locks the row for the rest of the transaction and returns its status, so
   * two approvers deciding at once are serialised and the second sees the
   * first one's decision (LEA-004 / TIM-003: decided once).
   */
  async lockForDecision(tx: TenantTx, id: string): Promise<string | null> {
    const rows = await tx<{ status: string }[]>`
      SELECT status FROM time_corrections
      WHERE id = ${id} AND organization_id = ${tx.__tenantContext.organizationId}
      FOR UPDATE
    `;
    return rows[0]?.status ?? null;
  }

  async updateDecision(
    tx: TenantTx,
    id: string,
    data: {
      status: "approved" | "rejected";
      approverId: string;
      decisionReason?: string | null | undefined;
      createdEventId?: string | null | undefined;
    },
  ): Promise<TimeCorrectionRow> {
    const updated = await tx<TimeCorrectionRow[]>`
      UPDATE time_corrections
      SET status = ${data.status},
          approver_id = ${data.approverId},
          decided_at = now(),
          decision_reason = ${data.decisionReason ?? null},
          created_event_id = ${data.createdEventId ?? null},
          updated_at = now()
      WHERE id = ${id} AND status = 'pending'
      RETURNING id, organization_id as "organizationId", employee_id as "employeeId",
                ref_event_id as "refEventId", proposed_event_type as "proposedEventType",
                proposed_occurred_at as "proposedOccurredAt", reason, status,
                approver_id as "approverId", decided_at as "decidedAt",
                decision_reason as "decisionReason", created_event_id as "createdEventId",
                created_at as "createdAt", updated_at as "updatedAt"
    `;

    return updated[0]!;
  }

  /**
   * The ids among `eventIds` that an approved correction request created
   * (TIM-003), so exports can mark their days as corrected even when the
   * added punch references no original event.
   */
  async listCreatedEventIds(
    tx: TenantTx,
    eventIds: readonly string[],
  ): Promise<Set<string>> {
    if (eventIds.length === 0) return new Set();
    const rows = await tx<{ id: string }[]>`
      SELECT created_event_id AS "id"
      FROM time_corrections
      WHERE status = 'approved'
        AND created_event_id = ANY(${[...eventIds]}::uuid[])
    `;
    return new Set(rows.map((row) => row.id));
  }
}
