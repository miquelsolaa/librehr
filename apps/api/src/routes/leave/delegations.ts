// Approval delegation routes (LEA-008).
import type { Hono } from "hono";
import {
  type AuthUser,
  createProblemDetails,
  CreateApprovalDelegationSchema,
  ListDelegationsQuerySchema,
} from "@librehr/contracts";
import { withTenant } from "@librehr/db";
import { requireAuth } from "../../middleware/auth.js";
import { ForbiddenError, ValidationError } from "../../errors/index.js";
import { can } from "../../policies/can.js";
import { approvesForOthers } from "../../policies/approvals.js";
import { requireEmployeeInTenant } from "../../lib/tenant-refs.js";
import { resolvePolicyContext } from "../../policies/context.js";
import { parseQuery } from "../../lib/validate.js";
import type { LeaveRouteDeps } from "./shared.js";

export function registerLeaveDelegationRoutes(
  router: Hono,
  deps: LeaveRouteDeps,
) {
  const { sql, leaveRepo, employeeRepo, auditRepo } = deps;

  // 12. GET /leave/delegations - List approval delegations (LEA-008)
  router.get("/leave/delegations", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    // A malformed id must not reach the uuid cast (500).
    const { employeeId: empId } = parseQuery(c, ListDelegationsQuerySchema);

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // Admins see the organization's delegations (optionally filtered);
        // everyone else only those they take part in. A user without a
        // linked employee takes part in none, so the list is empty rather
        // than unfiltered (delegation reasons may be sensitive).
        const ctx = await resolvePolicyContext(c, tx);
        if (can(ctx, "leave.request.read")) {
          return leaveRepo.listApprovalDelegations(tx, {
            kind: "organization",
            employeeId: empId,
          });
        }
        const { employeeId } = ctx;
        if (!employeeId) return [];
        return leaveRepo.listApprovalDelegations(tx, {
          kind: "participant",
          employeeId,
        });
      },
    );

    return c.json(
      result.map((d) => ({
        ...d,
        createdAt: d.createdAt.toISOString(),
      })),
    );
  });

  // 13. POST /leave/delegations - Create approval delegation (LEA-008)
  router.post("/leave/delegations", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const body = await c.req.json().catch(() => null);
    const parsed = CreateApprovalDelegationSchema.safeParse(body);

    if (!parsed.success) {
      const problem = createProblemDetails({
        status: 400,
        title: "Validation Error",
        detail: parsed.error.issues.map((e) => e.message).join(", "),
        code: "VALIDATION_ERROR",
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // A delegation hands over approve power, so only a role that
        // approves for others may create one; otherwise the delegate would
        // gain a power the delegator never had.
        const ctx = await resolvePolicyContext(c, tx);
        if (!approvesForOthers(ctx.role)) {
          throw new ForbiddenError({
            detail: "Only approvers can delegate leave approvals",
          });
        }
        const currentEmp = await employeeRepo.findByUserId(tx, user.id);
        if (!currentEmp) return null;
        if (parsed.data.delegateEmployeeId === currentEmp.id) {
          throw new ValidationError({
            status: 422,
            code: "SELF_DELEGATION",
            detail: "You cannot delegate approvals to yourself",
            issues: [
              { field: "delegateEmployeeId", message: "Must be someone else" },
            ],
          });
        }
        // Same 404 for another tenant's employee as for an unknown id.
        await requireEmployeeInTenant(tx, parsed.data.delegateEmployeeId, {
          code: "DELEGATE_NOT_FOUND",
          detail: "Delegate not found",
        });

        const delegation = await leaveRepo.createApprovalDelegation(tx, {
          managerEmployeeId: currentEmp.id,
          delegateEmployeeId: parsed.data.delegateEmployeeId,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
          reason: parsed.data.reason,
        });

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "leave.delegation.create",
          resourceType: "approval_delegation",
          resourceId: delegation.id,
          metadata: {
            managerEmployeeId: currentEmp.id,
            delegateEmployeeId: parsed.data.delegateEmployeeId,
            startDate: parsed.data.startDate,
            endDate: parsed.data.endDate,
          },
        });

        return delegation;
      },
    );

    if (!created) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Current employee profile not found",
        code: "EMPLOYEE_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(
      {
        ...created,
        createdAt: created.createdAt.toISOString(),
      },
      201,
    );
  });
}
