// Shared wiring and role helpers for the shift route files.
import type { Sql } from "postgres";
import type { AuthUser } from "@librehr/contracts";
import type {
  AuditRepository,
  EmployeeRepository,
  ShiftRepository,
} from "@librehr/db";
import { ForbiddenError } from "../errors/index.js";
import type { TimeTrackingConfig } from "../lib/time-tracking-config.js";
import { permissionScope, roleContext } from "../policies/can.js";

export interface ShiftRouteDeps {
  sql: Sql;
  shiftRepo: ShiftRepository;
  employeeRepo: EmployeeRepository;
  auditRepo: AuditRepository;
  /** TIM-005: the maximum hours a roster change warns about. */
  workingTimeLimits: TimeTrackingConfig["workingTimeLimits"];
}

/**
 * Rostering changes someone's working time, so it follows the time-record
 * correction scope: managers for their direct reports, admin/HR for the
 * organization.
 */
export const ROSTER_PERMISSION = "time.record.correct" as const;

/**
 * Role-level pre-filter for rostering: the roster scope must reach beyond
 * the caller's own records. Each employee is still checked against that
 * scope with `requireEmployeesInScope`.
 */
export function mayRoster(user: AuthUser): boolean {
  const scope = permissionScope(roleContext(user), ROSTER_PERMISSION);
  return scope !== null && scope !== "self";
}

export function requireShiftDefinitionAccess(user: AuthUser): void {
  if (!permissionScope(roleContext(user), "time.clock")) {
    throw new ForbiddenError({ detail: "You cannot view shift definitions" });
  }
}
