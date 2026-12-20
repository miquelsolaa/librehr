import type { TenantTx } from "../with-tenant.js";

/** A rostered working shift with its template's wall-clock times. */
export interface RosteredShiftRow {
  employeeId: string;
  locationId: string | null;
  date: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
}

/**
 * The minimum daily rest a schedule requires over a span of days. The
 * organization default has a null employee and open dates.
 */
export interface RestRequirementRow {
  employeeId: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  minimumDailyRestHours: number;
}

/** TIM-005: the data the working-time warnings of a roster change need. */
export class WorkingTimeRepository {
  /**
   * Working shifts of the employees on the given dates. Days off (no
   * template, or a template of type rest) are left out.
   */
  async listRosteredShifts(
    tx: TenantTx,
    employeeIds: readonly string[],
    dates: readonly string[],
  ): Promise<RosteredShiftRow[]> {
    if (employeeIds.length === 0 || dates.length === 0) return [];
    const orgId = tx.__tenantContext.organizationId;
    return tx<RosteredShiftRow[]>`
      SELECT a.employee_id AS "employeeId", e.location_id AS "locationId",
             a.date::text AS "date", t.start_time AS "startTime",
             t.end_time AS "endTime", t.break_minutes AS "breakMinutes"
      FROM shift_assignments a
      JOIN employees e
        ON e.id = a.employee_id AND e.organization_id = a.organization_id
      JOIN shift_templates t
        ON t.id = a.shift_template_id AND t.organization_id = a.organization_id
      WHERE a.organization_id = ${orgId}
        AND a.employee_id = ANY(${[...employeeIds]}::uuid[])
        AND a.date = ANY(${[...dates]}::date[])
        AND t.type <> 'rest'
      ORDER BY a.employee_id, a.date
    `;
  }

  /**
   * Rest each schedule assigned to the employees requires between two
   * dates, plus the organization default schedule's.
   */
  async listRestRequirements(
    tx: TenantTx,
    employeeIds: readonly string[],
    startDate: string,
    endDate: string,
  ): Promise<RestRequirementRow[]> {
    const orgId = tx.__tenantContext.organizationId;
    return tx<RestRequirementRow[]>`
      SELECT es.employee_id AS "employeeId",
             es.effective_from::text AS "effectiveFrom",
             es.effective_to::text AS "effectiveTo",
             s.minimum_daily_rest_hours::float AS "minimumDailyRestHours"
      FROM employee_schedules es
      JOIN schedules s
        ON s.id = es.schedule_id AND s.organization_id = es.organization_id
      WHERE es.organization_id = ${orgId}
        AND es.employee_id = ANY(${[...employeeIds]}::uuid[])
        AND es.effective_from <= ${endDate}::date
        AND (es.effective_to IS NULL OR es.effective_to >= ${startDate}::date)
      UNION ALL
      SELECT NULL, NULL, NULL, d.minimum_daily_rest_hours::float
      FROM (
        SELECT minimum_daily_rest_hours FROM schedules
        WHERE is_default = true AND organization_id = ${orgId}
        LIMIT 1
      ) d
    `;
  }
}
