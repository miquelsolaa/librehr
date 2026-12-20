// Blackout periods (LEA-007).
import type { TenantTx } from "../../with-tenant.js";

export class LeaveBlackoutsRepository {
  async createBlackoutPeriod(
    tx: TenantTx,
    data: {
      departmentId?: string | undefined;
      startDate: string;
      endDate: string;
      reason: string;
    },
  ): Promise<{
    id: string;
    organizationId: string;
    departmentId: string | null;
    startDate: string;
    endDate: string;
    reason: string;
    createdAt: Date;
  }> {
    const rows = await tx<
      {
        id: string;
        organizationId: string;
        departmentId: string | null;
        startDate: string;
        endDate: string;
        reason: string;
        createdAt: Date;
      }[]
    >`
      INSERT INTO blackout_periods (
        department_id, start_date, end_date, reason
      ) VALUES (
        ${data.departmentId ?? null},
        ${data.startDate},
        ${data.endDate},
        ${data.reason}
      )
      RETURNING id, organization_id as "organizationId", department_id as "departmentId",
                start_date::text as "startDate", end_date::text as "endDate",
                reason, created_at as "createdAt"
    `;
    return rows[0]!;
  }

  async listBlackoutPeriods(
    tx: TenantTx,
    departmentId?: string | undefined,
  ): Promise<
    {
      id: string;
      organizationId: string;
      departmentId: string | null;
      startDate: string;
      endDate: string;
      reason: string;
      createdAt: Date;
    }[]
  > {
    return tx<
      {
        id: string;
        organizationId: string;
        departmentId: string | null;
        startDate: string;
        endDate: string;
        reason: string;
        createdAt: Date;
      }[]
    >`
      SELECT id, organization_id as "organizationId", department_id as "departmentId",
             start_date::text as "startDate", end_date::text as "endDate",
             reason, created_at as "createdAt"
      FROM blackout_periods
      WHERE (${departmentId ?? null}::uuid IS NULL OR department_id IS NULL OR department_id = ${departmentId ?? null}::uuid)
      ORDER BY start_date ASC
    `;
  }

  /** One blackout of the current tenant (RLS-scoped), or null. */
  async findBlackoutPeriodById(
    tx: TenantTx,
    id: string,
  ): Promise<{
    id: string;
    departmentId: string | null;
    startDate: string;
    endDate: string;
  } | null> {
    const rows = await tx<
      {
        id: string;
        departmentId: string | null;
        startDate: string;
        endDate: string;
      }[]
    >`
      SELECT id, department_id as "departmentId",
             start_date::text as "startDate", end_date::text as "endDate"
      FROM blackout_periods
      WHERE id = ${id}
    `;
    return rows[0] ?? null;
  }

  /** Removes a blackout; returns false when the tenant has no such row. */
  async deleteBlackoutPeriod(tx: TenantTx, id: string): Promise<boolean> {
    const rows = await tx`
      DELETE FROM blackout_periods WHERE id = ${id} RETURNING id
    `;
    return rows.length > 0;
  }
}
