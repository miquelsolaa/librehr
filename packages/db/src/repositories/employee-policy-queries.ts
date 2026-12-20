// Policy identity and scope lookups of employees (no personal data is read).
import type { TenantTx } from "../with-tenant.js";
import type { EmployeePolicyIdentity } from "./employee-types.js";

/**
 * Resolves the employee linked to a user in the current organization and
 * their direct reports, for authorization scope checks.
 */
export async function findPolicyIdentity(
  tx: TenantTx,
  userId: string,
): Promise<EmployeePolicyIdentity | null> {
  const orgId = tx.__tenantContext.organizationId;
  const rows = await tx<
    {
      employeeId: string;
      departmentId: string | null;
      locationId: string | null;
      reports: string[] | null;
    }[]
  >`
    SELECT e.id as "employeeId", e.department_id as "departmentId",
           e.location_id as "locationId",
           ARRAY(
             SELECT r.id::text FROM employees r
             WHERE r.manager_id = e.id AND r.organization_id = ${orgId}
           ) as "reports"
    FROM employees e
    WHERE e.user_id = ${userId} AND e.organization_id = ${orgId}
    -- At most one row (employees_org_user_uidx, 0074); ordered anyway.
    ORDER BY e.created_at, e.id
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;
  return { ...row, reports: row.reports ?? [] };
}

/**
 * Scope fields of several employees in one query, for authorization checks
 * over a list (no personal data is read).
 */
export async function findScopeByIds(
  tx: TenantTx,
  ids: readonly string[],
): Promise<
  {
    id: string;
    organizationId: string;
    userId: string | null;
    managerId: string | null;
    departmentId: string | null;
    locationId: string | null;
  }[]
> {
  if (ids.length === 0) return [];
  return tx`
    SELECT id, organization_id as "organizationId", user_id as "userId",
           manager_id as "managerId", department_id as "departmentId",
           location_id as "locationId"
    FROM employees
    WHERE organization_id = ${tx.__tenantContext.organizationId}
      AND id = ANY(${[...ids]}::uuid[])
  `;
}
