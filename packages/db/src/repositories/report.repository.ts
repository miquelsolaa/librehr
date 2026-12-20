import { openColumn } from "../crypto/encrypted-columns.js";
import type { TenantTx } from "../with-tenant.js";
import type { OrgGroupKind } from "./org-group.repository.js";
import { EFFECTIVE_EMPLOYMENT_END } from "./employment-periods.js";

/** ORG-007: an employee's link to a department or group on a date. */
export interface HeadcountBreakdownLinkRow {
  employeeId: string;
  targetType: "department" | OrgGroupKind;
  targetId: string;
  targetName: string;
  /** True for the primary department (employees.department_id). */
  primary: boolean;
  allocationPercent: number | null;
}

/**
 * RPT-001/RPT-002: an approved leave request overlapping a period, with its
 * leave type's code and paid flag only. Notes and decision reasons are never
 * read: reports aggregate coarse categories, not reasons.
 */
export interface ApprovedAbsenceRow {
  employeeId: string;
  startDate: string;
  endDate: string;
  halfDayStart: boolean;
  halfDayEnd: boolean;
  leaveTypeCode: string;
  leaveTypeIsPaid: boolean;
}

/** RPT-002: payroll identifiers of one employee for a month. */
export interface PayrollIdentity {
  /** employments.employment_type of the latest employment in the period. */
  contractType: string | null;
  /** Decrypted DNI/NIE, only when requested; null when not stored. */
  nationalId: string | null;
}

export class ReportRepository {
  /**
   * Contract type and, when `withNationalId`, the decrypted DNI/NIE of each
   * employee (RPT-002). The national id is decrypted only for exports that
   * include that column (data minimisation); callers audit the export.
   */
  async getPayrollIdentities(
    tx: TenantTx,
    employeeIds: readonly string[],
    startDate: string,
    endDate: string,
    withNationalId: boolean,
  ): Promise<Map<string, PayrollIdentity>> {
    if (employeeIds.length === 0) return new Map();
    const orgId = tx.__tenantContext.organizationId;
    const rows = await tx<
      {
        id: string;
        nationalIdEncrypted: string | null;
        contractType: string | null;
      }[]
    >`
      SELECT e.id,
             CASE WHEN ${withNationalId} THEN e.national_id_encrypted END
               AS "nationalIdEncrypted",
             (SELECT x.employment_type FROM employments x
              WHERE x.employee_id = e.id AND x.organization_id = ${orgId}
                AND x.start_date <= ${endDate}::date
                AND COALESCE(${tx.unsafe(EFFECTIVE_EMPLOYMENT_END)}, 'infinity'::date)
                  >= ${startDate}::date
              ORDER BY x.start_date DESC, x.id DESC LIMIT 1) AS "contractType"
      FROM employees e
      WHERE e.organization_id = ${orgId} AND e.id IN ${tx([...employeeIds])}
    `;
    return new Map(
      rows.map((row) => [
        row.id,
        {
          contractType: row.contractType,
          nationalId: row.nationalIdEncrypted
            ? openColumn(row.nationalIdEncrypted, {
                table: "employees",
                column: "national_id_encrypted",
                organizationId: orgId,
                rowId: row.id,
              })
            : null,
        },
      ]),
    );
  }

  async getApprovedAbsences(
    tx: TenantTx,
    startDate: string,
    endDate: string,
  ): Promise<ApprovedAbsenceRow[]> {
    const orgId = tx.__tenantContext.organizationId;
    return tx<ApprovedAbsenceRow[]>`
      SELECT r.employee_id AS "employeeId",
             r.start_date::text AS "startDate", r.end_date::text AS "endDate",
             r.half_day_start AS "halfDayStart", r.half_day_end AS "halfDayEnd",
             t.code AS "leaveTypeCode", t.is_paid AS "leaveTypeIsPaid"
      FROM leave_requests r
      JOIN leave_types t
        ON t.id = r.leave_type_id AND t.organization_id = r.organization_id
      WHERE r.organization_id = ${orgId}
        AND r.status = 'approved'
        AND r.start_date <= ${endDate}::date
        AND r.end_date >= ${startDate}::date
      ORDER BY r.employee_id, r.start_date
    `;
  }

  /**
   * TIM-004/TIM-006: approved leave of some employees overlapping a period,
   * to take it out of their expected hours. Dates and half days only.
   */
  async getApprovedLeaveSpans(
    tx: TenantTx,
    employeeIds: readonly string[],
    startDate: string,
    endDate: string,
  ): Promise<
    Pick<
      ApprovedAbsenceRow,
      "employeeId" | "startDate" | "endDate" | "halfDayStart" | "halfDayEnd"
    >[]
  > {
    if (employeeIds.length === 0) return [];
    const orgId = tx.__tenantContext.organizationId;
    return tx`
      SELECT r.employee_id AS "employeeId",
             r.start_date::text AS "startDate", r.end_date::text AS "endDate",
             r.half_day_start AS "halfDayStart", r.half_day_end AS "halfDayEnd"
      FROM leave_requests r
      WHERE r.organization_id = ${orgId}
        AND r.employee_id = ANY(${[...employeeIds]}::uuid[])
        AND r.status = 'approved'
        AND r.start_date <= ${endDate}::date
        AND r.end_date >= ${startDate}::date
      ORDER BY r.employee_id, r.start_date
    `;
  }

  async getHeadcountSource(tx: TenantTx): Promise<
    {
      id: string;
      startDate: string | null;
      endDate: string | null;
      terminationDate: string | null;
      terminationReason: string | null;
      status: string;
      employmentCount: number;
    }[]
  > {
    return tx`
      SELECT e.id, e.status, e.termination_date::text AS "terminationDate",
             e.termination_reason AS "terminationReason",
             MIN(emp.start_date)::text AS "startDate",
             MIN(emp.end_date)::text AS "endDate",
             COUNT(emp.id)::int AS "employmentCount"
      FROM employees e
      LEFT JOIN employments emp ON emp.employee_id = e.id
        AND emp.organization_id = e.organization_id
      WHERE e.organization_id = ${tx.__tenantContext.organizationId}
      GROUP BY e.id
    `;
  }

  /**
   * ORG-007 (RPT-001): primary departments plus memberships active on
   * `date`, a calendar date in the organization's time zone. The primary is
   * the current one: employees.department_id keeps no history.
   */
  async getHeadcountBreakdownLinks(
    tx: TenantTx,
    date: string,
  ): Promise<HeadcountBreakdownLinkRow[]> {
    const orgId = tx.__tenantContext.organizationId;
    return tx<HeadcountBreakdownLinkRow[]>`
      SELECT e.id AS "employeeId", 'department' AS "targetType",
             d.id AS "targetId", d.name AS "targetName", true AS "primary",
             NULL::float8 AS "allocationPercent"
      FROM employees e
      JOIN departments d
        ON d.id = e.department_id AND d.organization_id = e.organization_id
      WHERE e.organization_id = ${orgId}
      UNION ALL
      SELECT m.employee_id, coalesce(g.kind, 'department'),
             coalesce(m.department_id, m.group_id), coalesce(d.name, g.name),
             false, m.allocation_percent::float8
      FROM employee_memberships m
      LEFT JOIN departments d
        ON d.id = m.department_id AND d.organization_id = m.organization_id
      LEFT JOIN org_groups g
        ON g.id = m.group_id AND g.organization_id = m.organization_id
      WHERE m.organization_id = ${orgId}
        AND m.start_date <= ${date}::date
        AND (m.end_date IS NULL OR m.end_date >= ${date}::date)
    `;
  }
}
