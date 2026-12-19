// Directory listing, export candidates and org chart reads of employees.
import type { TenantTx } from "../with-tenant.js";
import { EFFECTIVE_EMPLOYMENT_END } from "./employment-periods.js";
import type {
  DirectoryMembershipRow,
  EmployedDuringRow,
  EmployeeListItem,
  ListEmployeesFilters,
} from "./employee-types.js";

/** DOC-005 needs every candidate to distinguish a match from ambiguity. */
export async function listPayslipMatchTargets(tx: TenantTx) {
  return tx<
    Pick<EmployeeListItem, "id" | "firstName" | "lastName" | "email">[]
  >`
    SELECT id, first_name AS "firstName", last_name AS "lastName", email
    FROM employees
    WHERE organization_id = ${tx.__tenantContext.organizationId}
  `;
}

export async function listEmployees(
  tx: TenantTx,
  filters: ListEmployeesFilters = {},
): Promise<{ items: EmployeeListItem[]; total: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const searchPattern = filters.search
    ? `%${filters.search.trim().toLowerCase()}%`
    : null;
  const orgId = tx.__tenantContext.organizationId;
  const asOf = filters.asOf ?? null;
  const departmentId = filters.departmentId ?? null;
  const groupId = filters.groupId ?? null;
  const anyMembership = filters.membership === "any";
  // A fresh fragment per query: the list and the count use the same filter.
  const membershipFilter = () => tx`
    AND (${departmentId}::uuid IS NULL OR e.department_id = ${departmentId}
      OR (${anyMembership}::boolean AND EXISTS (
        SELECT 1 FROM employee_memberships em
        WHERE em.organization_id = ${orgId} AND em.employee_id = e.id
          AND em.department_id = ${departmentId}
          AND em.start_date <= ${asOf}::date
          AND (em.end_date IS NULL OR em.end_date >= ${asOf}::date)
      )))
    AND (${groupId}::uuid IS NULL OR EXISTS (
      SELECT 1 FROM employee_memberships em
      WHERE em.organization_id = ${orgId} AND em.employee_id = e.id
        AND em.group_id = ${groupId}
        AND em.start_date <= ${asOf}::date
        AND (em.end_date IS NULL OR em.end_date >= ${asOf}::date)
    ))
  `;

  const directoryFilter = () => tx`
    WHERE e.organization_id = ${orgId}
      AND (${searchPattern}::text IS NULL OR
           LOWER(e.first_name) LIKE ${searchPattern} OR
           LOWER(e.last_name) LIKE ${searchPattern} OR
           LOWER(e.email) LIKE ${searchPattern})
      ${membershipFilter()}
      AND (${filters.locationId ?? null}::uuid IS NULL OR e.location_id = ${filters.locationId ?? null})
      AND (${filters.status ?? null}::text IS NULL OR e.status = ${filters.status ?? null})
  `;

  // Limit the rows before resolving employment and manager details.
  const rows = await tx<Omit<EmployeeListItem, "secondaryMemberships">[]>`
    WITH directory_page AS (
      SELECT e.id, e.first_name, e.last_name, e.preferred_name, e.email,
             e.status, e.department_id, e.location_id, e.manager_id
      FROM employees e
      ${directoryFilter()}
      ORDER BY e.last_name, e.first_name, e.id
      LIMIT ${pageSize} OFFSET ${offset}
    )
    SELECT e.id, e.first_name as "firstName", e.last_name as "lastName",
           e.preferred_name as "preferredName", e.email, e.status,
           d.name as "departmentName",
           loc.name as "locationName",
           emp.job_title as "jobTitle",
           CONCAT(m.first_name, ' ', m.last_name) as "managerName"
    FROM directory_page e
    LEFT JOIN departments d ON d.id = e.department_id AND d.organization_id = ${orgId}
    LEFT JOIN locations loc ON loc.id = e.location_id AND loc.organization_id = ${orgId}
    LEFT JOIN employees m ON m.id = e.manager_id AND m.organization_id = ${orgId}
    LEFT JOIN LATERAL (
      SELECT job_title
      FROM employments
      WHERE employee_id = e.id AND organization_id = ${orgId}
      ORDER BY start_date DESC
      LIMIT 1
    ) emp ON true
    ORDER BY e.last_name, e.first_name, e.id
  `;

  const countResult = await tx<[{ count: string }]>`
    SELECT COUNT(*)::text as count
    FROM employees e
    ${directoryFilter()}
  `;

  const total = parseInt(countResult[0]?.count ?? "0", 10);
  const memberships = await activeMembershipsOf(
    tx,
    rows.map((r) => r.id),
    asOf,
  );
  return {
    items: rows.map((r) => ({
      ...r,
      secondaryMemberships: memberships.get(r.id) ?? [],
    })),
    total,
  };
}

/**
 * ORG-007: secondary memberships active on `date`, per employee, ordered
 * by type and name. Primary departments are not membership rows.
 */
async function activeMembershipsOf(
  tx: TenantTx,
  employeeIds: readonly string[],
  date: string | null,
): Promise<Map<string, DirectoryMembershipRow[]>> {
  const byEmployee = new Map<string, DirectoryMembershipRow[]>();
  if (!date || employeeIds.length === 0) return byEmployee;
  const orgId = tx.__tenantContext.organizationId;
  const rows = await tx<(DirectoryMembershipRow & { employeeId: string })[]>`
    SELECT m.employee_id as "employeeId",
           coalesce(g.kind, 'department') as type,
           coalesce(m.department_id, m.group_id) as id,
           coalesce(d.name, g.name) as name,
           m.allocation_percent::float8 as "allocationPercent"
    FROM employee_memberships m
    LEFT JOIN departments d
      ON d.id = m.department_id AND d.organization_id = ${orgId}
    LEFT JOIN org_groups g
      ON g.id = m.group_id AND g.organization_id = ${orgId}
    WHERE m.organization_id = ${orgId}
      AND m.employee_id = ANY(${[...employeeIds]}::uuid[])
      AND m.start_date <= ${date}::date
      AND (m.end_date IS NULL OR m.end_date >= ${date}::date)
    ORDER BY type, name, id
  `;
  for (const { employeeId, ...membership } of rows) {
    const list = byEmployee.get(employeeId) ?? [];
    list.push(membership);
    byEmployee.set(employeeId, list);
  }
  return byEmployee;
}

/**
 * Employees of the current tenant to list in a working-time record for a
 * period of local dates (TIM-006), ordered by last name, first name. An
 * employee is included when any of these holds:
 * - an employment record overlaps the period, its end clipped to the
 *   termination date when it started on or before it (a later re-hire
 *   is not clipped, so it is not dropped);
 * - they have no employment record (hire date unknown), did not leave
 *   before the period and are not an auditor (TIM-008: auditors are not
 *   employees, but older invitations created a row for them);
 * - they have a time event in the period, in their business zone
 *   (location, else organization): recorded work is never left out of an
 *   official record because HR data disagrees.
 */
export async function listEmployedDuring(
  tx: TenantTx,
  startDate: string,
  endDate: string,
): Promise<EmployedDuringRow[]> {
  const orgId = tx.__tenantContext.organizationId;
  return tx<EmployedDuringRow[]>`
    SELECT e.id, e.organization_id as "organizationId", e.user_id as "userId",
           e.department_id as "departmentId", e.manager_id as "managerId",
           e.location_id as "locationId",
           e.first_name as "firstName", e.last_name as "lastName"
    FROM employees e
    JOIN organizations o ON o.id = e.organization_id
    LEFT JOIN locations l
      ON l.id = e.location_id AND l.organization_id = e.organization_id
    WHERE e.organization_id = ${orgId}
      AND (
        EXISTS (
          -- Ends clipped by the termination date (EFFECTIVE_EMPLOYMENT_END),
          -- as in the export's employment days.
          SELECT 1 FROM employments x
          WHERE x.employee_id = e.id AND x.organization_id = ${orgId}
            AND x.start_date <= ${endDate}::date
            AND COALESCE(${tx.unsafe(EFFECTIVE_EMPLOYMENT_END)}, 'infinity'::date)
              >= ${startDate}::date
        )
        OR (
          NOT EXISTS (
            SELECT 1 FROM employments emp
            WHERE emp.employee_id = e.id AND emp.organization_id = ${orgId}
          )
          AND (e.termination_date IS NULL OR e.termination_date >= ${startDate}::date)
          -- Auditors were given an employee row on invitation before #39;
          -- they are not employed, so they never count as "hire date unknown".
          AND NOT EXISTS (
            SELECT 1 FROM memberships m
            WHERE m.user_id = e.user_id AND m.organization_id = ${orgId}
              AND m.role = 'auditor'
          )
        )
        OR EXISTS (
          -- Local midnights of the period in the employee's zone.
          SELECT 1 FROM time_events te
          WHERE te.employee_id = e.id AND te.organization_id = ${orgId}
            AND te.occurred_at >= (${startDate}::date::timestamp
              AT TIME ZONE COALESCE(l.timezone, o.timezone))
            AND te.occurred_at < ((${endDate}::date + 1)::timestamp
              AT TIME ZONE COALESCE(l.timezone, o.timezone))
        )
      )
    ORDER BY e.last_name, e.first_name, e.id
  `;
}

export async function findOrgChartItems(tx: TenantTx): Promise<
  {
    id: string;
    name: string;
    preferredName: string | null;
    email: string;
    jobTitle: string | null;
    departmentId: string | null;
    departmentName: string | null;
    locationName: string | null;
    managerId: string | null;
  }[]
> {
  return tx<
    {
      id: string;
      name: string;
      preferredName: string | null;
      email: string;
      jobTitle: string | null;
      departmentId: string | null;
      departmentName: string | null;
      locationName: string | null;
      managerId: string | null;
    }[]
  >`
    SELECT e.id,
           CONCAT(e.first_name, ' ', e.last_name) as name,
           e.preferred_name as "preferredName",
           e.email,
           emp.job_title as "jobTitle",
           e.department_id as "departmentId",
           d.name as "departmentName",
           loc.name as "locationName",
           e.manager_id as "managerId"
    FROM employees e
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN locations loc ON loc.id = e.location_id
    LEFT JOIN employments emp ON emp.employee_id = e.id AND emp.end_date IS NULL
    WHERE e.status != 'terminated'
    ORDER BY e.first_name ASC
  `;
}
