// Single-employee reads that other employee queries build on.
import type { TenantTx } from "../with-tenant.js";
import type { EmployeeProfile, EmployeeRow } from "./employee-types.js";

export async function findEmployeeByUserId(
  tx: TenantTx,
  userId: string,
): Promise<EmployeeProfile | null> {
  const rows = await tx<{ id: string }[]>`
    SELECT id FROM employees
    WHERE user_id = ${userId} AND organization_id = ${tx.__tenantContext.organizationId}
    -- At most one row (employees_org_user_uidx, 0074); ordered anyway.
    ORDER BY created_at, id
    LIMIT 1
  `;
  if (!rows[0]) return null;
  return findEmployeeById(tx, rows[0].id);
}

export async function findEmployeeById(
  tx: TenantTx,
  id: string,
): Promise<EmployeeProfile | null> {
  const rows = await tx<
    (EmployeeRow & {
      departmentName: string | null;
      locationName: string | null;
      managerName: string | null;
      jobTitle: string | null;
      employmentType: string | null;
      workingHoursPerWeek: number | null;
      startDate: string | null;
    })[]
  >`
    SELECT e.id, e.organization_id as "organizationId", e.user_id as "userId",
           e.department_id as "departmentId", e.manager_id as "managerId", e.location_id as "locationId",
           e.first_name as "firstName", e.last_name as "lastName",
           e.preferred_name as "preferredName", e.email, e.phone, e.address,
           e.birth_date::text as "birthDate", e.status,
           e.termination_date::text as "terminationDate", e.termination_reason as "terminationReason",
           e.national_id_encrypted as "nationalIdEncrypted", e.iban_encrypted as "ibanEncrypted",
           e.created_at as "createdAt", e.updated_at as "updatedAt",
           d.name as "departmentName",
           loc.name as "locationName",
           CONCAT(m.first_name, ' ', m.last_name) as "managerName",
           emp.job_title as "jobTitle",
           emp.employment_type as "employmentType",
           emp.working_hours_per_week::float as "workingHoursPerWeek",
           emp.start_date::text as "startDate"
    FROM employees e
    LEFT JOIN departments d ON d.id = e.department_id AND d.organization_id = ${tx.__tenantContext.organizationId}
    LEFT JOIN locations loc ON loc.id = e.location_id AND loc.organization_id = ${tx.__tenantContext.organizationId}
    LEFT JOIN employees m ON m.id = e.manager_id AND m.organization_id = ${tx.__tenantContext.organizationId}
    LEFT JOIN LATERAL (
      SELECT job_title, employment_type, working_hours_per_week, start_date
      FROM employments
      WHERE employee_id = e.id AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY start_date DESC
      LIMIT 1
    ) emp ON true
    WHERE e.id = ${id} AND e.organization_id = ${tx.__tenantContext.organizationId}
    LIMIT 1
  `;

  const row = rows[0];
  if (!row) return null;

  return {
    ...row,
    hasNationalId: !!row.nationalIdEncrypted,
    hasIban: !!row.ibanEncrypted,
  };
}
