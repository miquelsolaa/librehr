import { approvesForOthers } from "./approvals.js";
import { can, type PolicyUserContext } from "./can.js";

/** The department fields the blackout policy needs. */
export interface BlackoutDepartment {
  id: string;
  organizationId: string;
  leadEmployeeId: string | null;
}

/**
 * Role-level pre-filter for blackout writes, checked before any lookup so a
 * role that can never manage a blackout gets a plain 403.
 */
export function mayManageBlackouts(
  ctx: Pick<PolicyUserContext, "role">,
): boolean {
  const role = { ...ctx, userId: "", organizationId: "" };
  return can(role, "org.write") || approvesForOthers(ctx.role);
}

/**
 * LEA-007: who may create or remove a blackout. A blackout blocks leave for
 * everyone it covers, so an org-wide one (`department` null) needs
 * `org.write`. A department blackout needs `org.write`, or approve scope
 * beyond self plus being that department's lead (`lead_employee_id`), a
 * stored fact rather than an inference from reporting lines.
 *
 * @example
 * canManageBlackout(managerCtx, null); // false: org-wide needs org.write
 * canManageBlackout(managerCtx, { id, organizationId, leadEmployeeId: managerCtx.employeeId }); // true
 */
export function canManageBlackout(
  ctx: PolicyUserContext,
  department: BlackoutDepartment | null,
): boolean {
  if (department === null) return can(ctx, "org.write");
  if (department.organizationId !== ctx.organizationId) return false;
  if (can(ctx, "org.write")) return true;
  return (
    approvesForOthers(ctx.role) &&
    Boolean(ctx.employeeId) &&
    department.leadEmployeeId === ctx.employeeId
  );
}
