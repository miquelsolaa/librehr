// Shift swap queries: split from shift.repository.ts to keep files small.
import type { TenantTx } from "../with-tenant.js";
import type { ShiftSwapRow } from "./shift-types.js";

export class ShiftSwapRepository {
  async getShiftSwaps(
    tx: TenantTx,
    filter?:
      | { employeeId?: string | undefined; status?: string | undefined }
      | undefined,
  ): Promise<ShiftSwapRow[]> {
    return tx<ShiftSwapRow[]>`
      SELECT s.id, s.organization_id as "organizationId",
             s.requester_id as "requesterId", concat(er.first_name, ' ', er.last_name) as "requesterName",
             s.target_employee_id as "targetEmployeeId", concat(et.first_name, ' ', et.last_name) as "targetEmployeeName",
             s.requester_date::text as "requesterDate",
             s.target_date::text as "targetDate",
             s.status, s.reason, s.approver_id as "approverId", s.decided_at as "decidedAt",
             s.created_at as "createdAt", s.updated_at as "updatedAt"
      FROM shift_swaps s
      JOIN employees er ON er.id = s.requester_id
      JOIN employees et ON et.id = s.target_employee_id
      WHERE (${filter?.status ?? null}::text IS NULL OR s.status = ${filter?.status ?? null})
        AND (
          ${filter?.employeeId ?? null}::uuid IS NULL
          OR s.requester_id = ${filter?.employeeId ?? null}
          OR s.target_employee_id = ${filter?.employeeId ?? null}
        )
      ORDER BY s.created_at DESC
    `;
  }

  async createShiftSwap(
    tx: TenantTx,
    data: {
      requesterId: string;
      targetEmployeeId: string;
      requesterDate: string;
      targetDate: string;
      reason?: string | undefined;
    },
  ): Promise<ShiftSwapRow> {
    const rows = await tx<ShiftSwapRow[]>`
      INSERT INTO shift_swaps (
        requester_id, target_employee_id, requester_date, target_date, reason
      )
      VALUES (
        ${data.requesterId},
        ${data.targetEmployeeId},
        ${data.requesterDate}::date,
        ${data.targetDate}::date,
        ${data.reason ?? null}
      )
      RETURNING id, organization_id as "organizationId",
                requester_id as "requesterId",
                target_employee_id as "targetEmployeeId",
                requester_date::text as "requesterDate",
                target_date::text as "targetDate",
                status, reason, approver_id as "approverId", decided_at as "decidedAt",
                created_at as "createdAt", updated_at as "updatedAt"
    `;
    return rows[0]!;
  }

  async findShiftSwapById(
    tx: TenantTx,
    swapId: string,
  ): Promise<ShiftSwapRow | null> {
    const rows = await tx<ShiftSwapRow[]>`
      SELECT id, organization_id as "organizationId",
             requester_id as "requesterId", target_employee_id as "targetEmployeeId",
             requester_date::text as "requesterDate", target_date::text as "targetDate",
             status, reason, approver_id as "approverId", decided_at as "decidedAt",
             created_at as "createdAt", updated_at as "updatedAt"
      FROM shift_swaps
      WHERE id = ${swapId} AND organization_id = ${tx.__tenantContext.organizationId}
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  /**
   * Locks the swap for the rest of the transaction and returns its status, so
   * two approvers deciding at once are serialised and the second sees the
   * first one's decision (TIM-004: decided once).
   */
  async lockShiftSwapForDecision(
    tx: TenantTx,
    swapId: string,
  ): Promise<string | null> {
    const rows = await tx<{ status: string }[]>`
      SELECT status FROM shift_swaps
      WHERE id = ${swapId} AND organization_id = ${tx.__tenantContext.organizationId}
      FOR UPDATE
    `;
    return rows[0]?.status ?? null;
  }

  /**
   * Decides a pending swap and, on approval, exchanges the two roster
   * entries. Returns null when the swap does not exist or is no longer
   * pending: nothing is written in that case. Callers lock the row first
   * with `lockShiftSwapForDecision`.
   */
  async decideShiftSwap(
    tx: TenantTx,
    swapId: string,
    decision: {
      status: "approved" | "rejected";
      approverId: string;
    },
  ): Promise<ShiftSwapRow | null> {
    const updated = await tx<ShiftSwapRow[]>`
      UPDATE shift_swaps
      SET status = ${decision.status},
          approver_id = ${decision.approverId},
          decided_at = now(),
          updated_at = now()
      WHERE id = ${swapId}
        AND organization_id = ${tx.__tenantContext.organizationId}
        AND status = 'pending'
      RETURNING id, organization_id as "organizationId",
                requester_id as "requesterId",
                target_employee_id as "targetEmployeeId",
                requester_date::text as "requesterDate",
                target_date::text as "targetDate",
                status, reason, approver_id as "approverId", decided_at as "decidedAt",
                created_at as "createdAt", updated_at as "updatedAt"
    `;
    const swap = updated[0];
    if (!swap) return null;

    // If approved, swap the assignments in shift_assignments table
    if (decision.status === "approved") {
      const requesterAssign = await tx<
        Array<{ shift_template_id: string | null }>
      >`
        SELECT shift_template_id FROM shift_assignments
        WHERE employee_id = ${swap.requesterId} AND date = ${swap.requesterDate}::date
        LIMIT 1
      `;
      const targetAssign = await tx<
        Array<{ shift_template_id: string | null }>
      >`
        SELECT shift_template_id FROM shift_assignments
        WHERE employee_id = ${swap.targetEmployeeId} AND date = ${swap.targetDate}::date
        LIMIT 1
      `;

      const reqShift = requesterAssign[0]?.shift_template_id ?? null;
      const targetShift = targetAssign[0]?.shift_template_id ?? null;

      // Swap them
      await tx`
        UPDATE shift_assignments
        SET shift_template_id = ${targetShift}, updated_at = now()
        WHERE employee_id = ${swap.requesterId} AND date = ${swap.requesterDate}::date
      `;
      await tx`
        UPDATE shift_assignments
        SET shift_template_id = ${reqShift}, updated_at = now()
        WHERE employee_id = ${swap.targetEmployeeId} AND date = ${swap.targetDate}::date
      `;
    }

    return swap;
  }
}
