import type { Context } from "hono";
import { planPrimaryDepartmentChange } from "@librehr/core";
import {
  AuditRepository,
  EmployeeMembershipRepository,
  type TenantTx,
} from "@librehr/db";
import { ConflictError } from "../errors/index.js";
import { businessToday } from "./business-date.js";

// Moved to tenant-refs.ts; re-exported so existing call sites keep working.
export { requireDepartmentInTenant } from "./tenant-refs.js";

const memberships = new EmployeeMembershipRepository();
const audit = new AuditRepository();

/**
 * ORG-007 (ADR 0008 decision 3): when the primary department changes to one
 * the employee holds as a secondary, that secondary ends the day before (the
 * organization's business date), in the caller's transaction, so primary and
 * secondaries stay disjoint. A secondary that starts today or later cannot
 * end before it starts: the change is refused with 409 and the membership
 * must be adjusted first. Audited with ids only.
 */
export async function endSecondariesInNewPrimary(
  c: Context,
  tx: TenantTx,
  input: { employeeId: string; departmentId: string; actorId: string },
): Promise<void> {
  const rows = await memberships.listForEmployee(tx, input.employeeId);
  const today = await businessToday(c, tx);
  const plan = planPrimaryDepartmentChange(rows, input.departmentId, today);
  if (plan.conflicts.length > 0)
    throw new ConflictError({
      code: "PRIMARY_OVERLAPS_SECONDARY",
      detail:
        "The employee has a membership in this department starting today or later; change or end it first",
    });
  for (const { membership, endDate } of plan.toEnd) {
    await memberships.end(tx, input.employeeId, membership.id, {
      endDate,
      endedBy: input.actorId,
      endReason: "primary_changed",
    });
    await audit.log(tx, {
      actorId: input.actorId,
      action: "employee.membership.end",
      resourceType: "employee",
      resourceId: input.employeeId,
      metadata: { membershipId: membership.id },
    });
  }
}
