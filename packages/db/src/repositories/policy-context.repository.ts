import type { TenantTx } from "../with-tenant.js";
import type { EmployeePolicyIdentity } from "./employee.repository.js";
import type { PolicySettings } from "./org.repository.js";

export interface PolicyIdentityWithSettings {
  identity: EmployeePolicyIdentity;
  /** Null when the tenant's organization row is not found (fail closed). */
  settings: PolicySettings | null;
}

/**
 * What every scoped authorization check starts from, read in one round trip:
 * `EmployeeRepository.findPolicyIdentity` joined with
 * `OrganizationRepository.getPolicySettings` for the employee's location.
 * The two used to be separate statements on every request.
 */
export class PolicyContextRepository {
  /** Null when the user has no employee in the current organization. */
  async findIdentityWithSettings(
    tx: TenantTx,
    userId: string,
  ): Promise<PolicyIdentityWithSettings | null> {
    const orgId = tx.__tenantContext.organizationId;
    const rows = await tx<
      {
        employeeId: string;
        departmentId: string | null;
        locationId: string | null;
        reports: string[] | null;
        timeZone: string | null;
        secondaryLeadVisibility:
          PolicySettings["secondaryLeadVisibility"] | null;
      }[]
    >`
      SELECT e.id as "employeeId", e.department_id as "departmentId",
             e.location_id as "locationId",
             ARRAY(
               SELECT r.id::text FROM employees r
               WHERE r.manager_id = e.id AND r.organization_id = ${orgId}
             ) as "reports",
             COALESCE(l.timezone, o.timezone) AS "timeZone",
             o.secondary_lead_visibility AS "secondaryLeadVisibility"
      FROM employees e
      -- LEFT JOIN: an employee without an organization row still yields the
      -- identity, with null settings, as the two separate lookups did.
      LEFT JOIN organizations o ON o.id = ${orgId}
      LEFT JOIN locations l
        ON l.id = e.location_id AND l.organization_id = o.id
      WHERE e.user_id = ${userId} AND e.organization_id = ${orgId}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return null;
    const { timeZone, secondaryLeadVisibility, ...identity } = row;
    return {
      identity: { ...identity, reports: identity.reports ?? [] },
      settings:
        timeZone !== null && secondaryLeadVisibility !== null
          ? { timeZone, secondaryLeadVisibility }
          : null,
    };
  }
}
