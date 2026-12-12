// The public employee repository. The queries live in the employee-*-queries
// modules, split by concern; this class keeps the original method surface.
import type { TenantTx } from "../with-tenant.js";
import {
  loadEmploymentPeriods,
  type EmploymentSpan,
} from "./employment-periods.js";
import {
  findOrgChartItems,
  listEmployedDuring,
  listEmployees,
  listPayslipMatchTargets,
} from "./employee-directory-queries.js";
import {
  findByIdentifier,
  isKioskBadgeTaken,
  setKioskBadge,
  setKioskPin,
  upgradeKioskPinHash,
} from "./employee-kiosk-queries.js";
import {
  findPolicyIdentity,
  findScopeByIds,
} from "./employee-policy-queries.js";
import {
  findEmployeeById,
  findEmployeeByUserId,
} from "./employee-profile-queries.js";
import {
  createEmployee,
  revealSensitiveField,
  terminateEmployee,
  updateEmployee,
  updateSelfService,
} from "./employee-write-queries.js";

export type {
  CreateEmployeeData,
  DirectoryMembershipRow,
  EmployedDuringRow,
  EmployeeListItem,
  EmployeePolicyIdentity,
  EmployeeProfile,
  EmployeeRow,
  ListEmployeesFilters,
  UpdateEmployeeData,
} from "./employee-types.js";

export class EmployeeRepository {
  /**
   * Resolves the employee linked to a user in the current organization and
   * their direct reports, for authorization scope checks.
   */
  findPolicyIdentity(...args: Parameters<typeof findPolicyIdentity>) {
    return findPolicyIdentity(...args);
  }

  /**
   * Scope fields of several employees in one query, for authorization checks
   * over a list (no personal data is read).
   */
  findScopeByIds(...args: Parameters<typeof findScopeByIds>) {
    return findScopeByIds(...args);
  }

  findByUserId(...args: Parameters<typeof findEmployeeByUserId>) {
    return findEmployeeByUserId(...args);
  }

  findById(...args: Parameters<typeof findEmployeeById>) {
    return findEmployeeById(...args);
  }

  /** DOC-005 needs every candidate to distinguish a match from ambiguity. */
  listPayslipMatchTargets(...args: Parameters<typeof listPayslipMatchTargets>) {
    return listPayslipMatchTargets(...args);
  }

  list(...args: Parameters<typeof listEmployees>) {
    return listEmployees(...args);
  }

  /** Employees to list in a working-time record for a period (TIM-006). */
  listEmployedDuring(...args: Parameters<typeof listEmployedDuring>) {
    return listEmployedDuring(...args);
  }

  /**
   * Employment periods overlapping a period of local dates, per employee
   * (TIM-006); see {@link loadEmploymentPeriods}.
   */
  employmentPeriods(
    tx: TenantTx,
    employeeIds: readonly string[],
    periodStart: string,
    periodEnd: string,
  ): Promise<Map<string, EmploymentSpan[] | null>> {
    return loadEmploymentPeriods(tx, employeeIds, periodStart, periodEnd);
  }

  create(...args: Parameters<typeof createEmployee>) {
    return createEmployee(...args);
  }

  /** Never writes `status`: that changes only through `terminate`. */
  update(...args: Parameters<typeof updateEmployee>) {
    return updateEmployee(...args);
  }

  terminate(...args: Parameters<typeof terminateEmployee>) {
    return terminateEmployee(...args);
  }

  revealSensitiveField(...args: Parameters<typeof revealSensitiveField>) {
    return revealSensitiveField(...args);
  }

  findOrgChartItems(...args: Parameters<typeof findOrgChartItems>) {
    return findOrgChartItems(...args);
  }

  updateSelfService(...args: Parameters<typeof updateSelfService>) {
    return updateSelfService(...args);
  }

  // TIM-010: Tablet kiosk authentication & identification
  setKioskPin(...args: Parameters<typeof setKioskPin>) {
    return setKioskPin(...args);
  }

  /** TIM-010: whether another employee of the tenant already holds `badgeId`. */
  isKioskBadgeTaken(...args: Parameters<typeof isKioskBadgeTaken>) {
    return isKioskBadgeTaken(...args);
  }

  /** TIM-010: assigns (or with null, clears) an employee's kiosk badge. */
  setKioskBadge(...args: Parameters<typeof setKioskBadge>) {
    return setKioskBadge(...args);
  }

  /** Replaces only the stored PIN hash, e.g. to upgrade a legacy hash. */
  upgradeKioskPinHash(...args: Parameters<typeof upgradeKioskPinHash>) {
    return upgradeKioskPinHash(...args);
  }

  /** TIM-010: the kiosk lookup (id, then badge, then email; fails closed). */
  findByIdentifier(...args: Parameters<typeof findByIdentifier>) {
    return findByIdentifier(...args);
  }
}
