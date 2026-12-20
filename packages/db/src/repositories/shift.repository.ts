import type { TenantTx } from "../with-tenant.js";
import type {
  ShiftAssignmentRow,
  ShiftPatternRow,
  ShiftPatternStepRow,
  ShiftTemplateRow,
} from "./shift-types.js";
import { ShiftSwapRepository } from "./shift-swap.repository.js";

export type {
  ShiftAssignmentRow,
  ShiftPatternRow,
  ShiftPatternStepRow,
  ShiftSwapRow,
  ShiftTemplateRow,
} from "./shift-types.js";

/**
 * Roster entries written per INSERT. Five parameters each, so a batch stays
 * far below the 65 535 parameters one Postgres statement accepts.
 */
const ASSIGN_BATCH_SIZE = 1000;

export class ShiftRepository extends ShiftSwapRepository {
  async getShiftTemplates(tx: TenantTx): Promise<ShiftTemplateRow[]> {
    return tx<ShiftTemplateRow[]>`
      SELECT id, organization_id as "organizationId", name, code, type,
             start_time as "startTime", end_time as "endTime", color,
             break_minutes as "breakMinutes",
             created_at as "createdAt", updated_at as "updatedAt"
      FROM shift_templates
      ORDER BY code ASC
    `;
  }

  async createShiftTemplate(
    tx: TenantTx,
    data: {
      name: string;
      code: string;
      type: string;
      startTime: string;
      endTime: string;
      color?: string;
      breakMinutes?: number;
    },
  ): Promise<ShiftTemplateRow> {
    const rows = await tx<ShiftTemplateRow[]>`
      INSERT INTO shift_templates (
        name, code, type, start_time, end_time, color, break_minutes
      )
      VALUES (
        ${data.name},
        ${data.code},
        ${data.type},
        ${data.startTime},
        ${data.endTime},
        ${data.color ?? "#3b82f6"},
        ${data.breakMinutes ?? 30}
      )
      RETURNING id, organization_id as "organizationId", name, code, type,
                start_time as "startTime", end_time as "endTime", color,
                break_minutes as "breakMinutes",
                created_at as "createdAt", updated_at as "updatedAt"
    `;
    return rows[0]!;
  }

  async getShiftPatterns(tx: TenantTx): Promise<ShiftPatternRow[]> {
    return tx<ShiftPatternRow[]>`
      SELECT id, organization_id as "organizationId", name, cycle_days as "cycleDays",
             description, created_at as "createdAt", updated_at as "updatedAt"
      FROM shift_patterns
      ORDER BY created_at DESC
    `;
  }

  async getShiftPatternSteps(
    tx: TenantTx,
    patternId: string,
  ): Promise<ShiftPatternStepRow[]> {
    return tx<ShiftPatternStepRow[]>`
      SELECT s.id, s.organization_id as "organizationId", s.pattern_id as "patternId",
             s.step_order as "stepOrder", s.shift_template_id as "shiftTemplateId",
             s.is_rest as "isRest",
             t.code as "shiftCode", t.name as "shiftName"
      FROM shift_pattern_steps s
      LEFT JOIN shift_templates t ON t.id = s.shift_template_id
      WHERE s.pattern_id = ${patternId}
      ORDER BY s.step_order ASC
    `;
  }

  /** Steps of every pattern of the tenant, in one query. */
  async listShiftPatternSteps(tx: TenantTx): Promise<ShiftPatternStepRow[]> {
    return tx<ShiftPatternStepRow[]>`
      SELECT s.id, s.organization_id as "organizationId", s.pattern_id as "patternId",
             s.step_order as "stepOrder", s.shift_template_id as "shiftTemplateId",
             s.is_rest as "isRest",
             t.code as "shiftCode", t.name as "shiftName"
      FROM shift_pattern_steps s
      LEFT JOIN shift_templates t ON t.id = s.shift_template_id
      WHERE s.organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY s.pattern_id, s.step_order ASC
    `;
  }

  async createShiftPattern(
    tx: TenantTx,
    data: {
      name: string;
      cycleDays: number;
      description?: string | undefined;
      steps: Array<{
        stepOrder: number;
        shiftTemplateId?: string | null | undefined;
        isRest: boolean;
      }>;
    },
  ): Promise<ShiftPatternRow> {
    const patternRows = await tx<ShiftPatternRow[]>`
      INSERT INTO shift_patterns (name, cycle_days, description)
      VALUES (${data.name}, ${data.cycleDays}, ${data.description ?? null})
      RETURNING id, organization_id as "organizationId", name, cycle_days as "cycleDays",
                description, created_at as "createdAt", updated_at as "updatedAt"
    `;
    const pattern = patternRows[0]!;

    for (const step of data.steps) {
      await tx`
        INSERT INTO shift_pattern_steps (pattern_id, step_order, shift_template_id, is_rest)
        VALUES (${pattern.id}, ${step.stepOrder}, ${step.shiftTemplateId ?? null}, ${step.isRest})
      `;
    }

    return pattern;
  }

  async getShiftAssignments(
    tx: TenantTx,
    filter: {
      startDate: string;
      endDate: string;
      employeeId?: string | undefined;
    },
  ): Promise<ShiftAssignmentRow[]> {
    if (filter.employeeId) {
      return tx<ShiftAssignmentRow[]>`
        SELECT a.id, a.organization_id as "organizationId", a.employee_id as "employeeId",
               concat(e.first_name, ' ', e.last_name) as "employeeName",
               a.date::text as "date", a.shift_template_id as "shiftTemplateId",
               t.code as "shiftCode", t.name as "shiftName", t.type as "shiftType",
               t.start_time as "startTime", t.end_time as "endTime", t.color,
               a.status, a.notes,
               a.created_at as "createdAt", a.updated_at as "updatedAt"
        FROM shift_assignments a
        JOIN employees e ON e.id = a.employee_id
        LEFT JOIN shift_templates t ON t.id = a.shift_template_id
        WHERE a.employee_id = ${filter.employeeId}
          AND a.date >= ${filter.startDate}::date
          AND a.date <= ${filter.endDate}::date
        ORDER BY a.date ASC
      `;
    }

    return tx<ShiftAssignmentRow[]>`
      SELECT a.id, a.organization_id as "organizationId", a.employee_id as "employeeId",
             concat(e.first_name, ' ', e.last_name) as "employeeName",
             a.date::text as "date", a.shift_template_id as "shiftTemplateId",
             t.code as "shiftCode", t.name as "shiftName", t.type as "shiftType",
             t.start_time as "startTime", t.end_time as "endTime", t.color,
             a.status, a.notes,
             a.created_at as "createdAt", a.updated_at as "updatedAt"
      FROM shift_assignments a
      JOIN employees e ON e.id = a.employee_id
      LEFT JOIN shift_templates t ON t.id = a.shift_template_id
      WHERE a.date >= ${filter.startDate}::date
        AND a.date <= ${filter.endDate}::date
      ORDER BY a.date ASC, e.last_name ASC
    `;
  }

  /**
   * TIM-003: the shift each employee is rostered for on calendar `date`
   * (their local business day), with the template's wall-clock times. Days
   * without an assignment, or whose assignment has no template (a day off),
   * are absent. There is one row per employee and date (unique index of
   * migration 0073). Every status counts
   * (scheduled, confirmed, completed): none of them means the shift was
   * dropped. Revisit if a cancelled status is ever added.
   */
  async listScheduledShiftsOnDate(
    tx: TenantTx,
    date: string,
  ): Promise<
    {
      employeeId: string;
      shiftType: string;
      startTime: string;
      endTime: string;
    }[]
  > {
    return tx<
      {
        employeeId: string;
        shiftType: string;
        startTime: string;
        endTime: string;
      }[]
    >`
      SELECT DISTINCT ON (a.employee_id)
             a.employee_id as "employeeId", t.type as "shiftType",
             t.start_time as "startTime", t.end_time as "endTime"
      FROM shift_assignments a
      JOIN shift_templates t
        ON t.id = a.shift_template_id AND t.organization_id = a.organization_id
      WHERE a.organization_id = ${tx.__tenantContext.organizationId}
        AND a.date = ${date}::date
      ORDER BY a.employee_id, a.updated_at DESC, a.id
    `;
  }

  async assignShifts(
    tx: TenantTx,
    assignments: Array<{
      employeeId: string;
      date: string;
      shiftTemplateId?: string | null | undefined;
      status?: string | undefined;
      notes?: string | undefined;
    }>,
  ): Promise<void> {
    // One statement cannot touch the same row twice: the last entry for an
    // employee and date wins, as it did when entries were written in order.
    const byKey = new Map<string, (typeof assignments)[number]>();
    for (const a of assignments) byKey.set(`${a.employeeId}_${a.date}`, a);
    // Sorted so concurrent writers take row locks in the same order.
    const rows = [...byKey.entries()]
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([, a]) => ({
        employee_id: a.employeeId,
        date: a.date,
        shift_template_id: a.shiftTemplateId ?? null,
        status: a.status ?? "scheduled",
        notes: a.notes ?? null,
      }));

    for (let i = 0; i < rows.length; i += ASSIGN_BATCH_SIZE) {
      const batch = rows.slice(i, i + ASSIGN_BATCH_SIZE);
      await tx`
        INSERT INTO shift_assignments ${tx(
          batch,
          "employee_id",
          "date",
          "shift_template_id",
          "status",
          "notes",
        )}
        ON CONFLICT (organization_id, employee_id, date) DO UPDATE
        SET shift_template_id = EXCLUDED.shift_template_id,
            status = EXCLUDED.status,
            notes = EXCLUDED.notes,
            updated_at = now()
      `;
    }
  }
}
