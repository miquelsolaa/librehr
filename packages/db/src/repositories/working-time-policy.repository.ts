import type { TenantTx } from "../with-tenant.js";

/** A stored `working_time_policies` row (TIM-005). */
export interface WorkingTimePolicyRow {
  minimumDailyRestHours: number;
  maximumDailyHours: number;
  maximumWeeklyHours: number;
  weeklyHoursAveraging: string;
}

/**
 * TIM-005: the organization's working-time policy. At most one row per
 * organization; a missing row means the statutory defaults, which the
 * caller supplies. RLS-scoped through TenantTx, and every query also
 * filters on the context's organization explicitly.
 */
export class WorkingTimePolicyRepository {
  async get(tx: TenantTx): Promise<WorkingTimePolicyRow | null> {
    const [row] = await tx<WorkingTimePolicyRow[]>`
      SELECT minimum_daily_rest_hours::float AS "minimumDailyRestHours",
             maximum_daily_hours::float AS "maximumDailyHours",
             maximum_weekly_hours::float AS "maximumWeeklyHours",
             weekly_hours_averaging AS "weeklyHoursAveraging"
      FROM working_time_policies
      WHERE organization_id = ${tx.__tenantContext.organizationId}
    `;
    return row ?? null;
  }

  /**
   * Stores `policy` and returns the policy it replaced: the stored row, or
   * `defaults` when there was none. The row is created from `defaults` and
   * locked first, so concurrent saves are serialized and each one reports
   * the policy it really replaced.
   */
  async save(
    tx: TenantTx,
    data: {
      policy: WorkingTimePolicyRow;
      defaults: WorkingTimePolicyRow;
      actorId: string;
    },
  ): Promise<WorkingTimePolicyRow> {
    const orgId = tx.__tenantContext.organizationId;
    const { defaults, policy } = data;
    await tx`
      INSERT INTO working_time_policies (
        organization_id, minimum_daily_rest_hours, maximum_daily_hours,
        maximum_weekly_hours, weekly_hours_averaging, updated_by
      ) VALUES (
        ${orgId}, ${defaults.minimumDailyRestHours}, ${defaults.maximumDailyHours},
        ${defaults.maximumWeeklyHours}, ${defaults.weeklyHoursAveraging}, ${data.actorId}
      )
      ON CONFLICT (organization_id) DO NOTHING
    `;
    const [previous] = await tx<WorkingTimePolicyRow[]>`
      SELECT minimum_daily_rest_hours::float AS "minimumDailyRestHours",
             maximum_daily_hours::float AS "maximumDailyHours",
             maximum_weekly_hours::float AS "maximumWeeklyHours",
             weekly_hours_averaging AS "weeklyHoursAveraging"
      FROM working_time_policies
      WHERE organization_id = ${orgId}
      FOR UPDATE
    `;
    await tx`
      UPDATE working_time_policies
      SET minimum_daily_rest_hours = ${policy.minimumDailyRestHours},
          maximum_daily_hours = ${policy.maximumDailyHours},
          maximum_weekly_hours = ${policy.maximumWeeklyHours},
          weekly_hours_averaging = ${policy.weeklyHoursAveraging},
          updated_by = ${data.actorId},
          updated_at = now()
      WHERE organization_id = ${orgId}
    `;
    return previous ?? defaults;
  }
}
