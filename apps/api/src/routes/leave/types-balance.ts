// GET/POST /leave/types and GET /leave/balance (LEA-001, LEA-005).
import type { Hono } from "hono";
import {
  type AuthUser,
  createProblemDetails,
  CreateLeaveTypeRequestSchema,
  LeaveBalanceQuerySchema,
} from "@librehr/contracts";
import {
  balancesByLeaveType,
  runningBalancesByLeaveType,
  totalLedger,
} from "@librehr/core";
import { withTenant } from "@librehr/db";
import { requireAuth } from "../../middleware/auth.js";
import { can } from "../../policies/can.js";
import { canOnEmployee, resolvePolicyContext } from "../../policies/context.js";
import { parseQuery } from "../../lib/validate.js";
import type { LeaveRouteDeps } from "./shared.js";

export function registerLeaveTypesAndBalanceRoutes(
  router: Hono,
  deps: LeaveRouteDeps,
) {
  const { sql, leaveRepo, employeeRepo } = deps;

  // 1. GET /leave/types - List configurable leave types
  router.get("/leave/types", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const types = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return leaveRepo.getLeaveTypes(tx);
      },
    );

    return c.json(types);
  });

  // 2. POST /leave/types - Create leave type (admin only)
  router.post("/leave/types", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "org.write",
    );

    if (!allowed) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to configure leave types",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const body = await c.req.json().catch(() => null);
    const parsed = CreateLeaveTypeRequestSchema.safeParse(body);
    if (!parsed.success) {
      const problem = createProblemDetails({
        status: 400,
        title: "Bad Request",
        detail: parsed.error.issues.map((e) => e.message).join(", "),
        code: "VALIDATION_ERROR",
        errors: parsed.error.issues.map((i) => ({
          field: i.path.join("."),
          message: i.message,
        })),
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return leaveRepo.createLeaveType(tx, parsed.data);
      },
    );

    return c.json(created, 201);
  });

  // 3. GET /leave/balance - Get employee's leave balance summary & ledger timeline
  router.get("/leave/balance", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { employeeId: requestedEmployeeId } = parseQuery(
      c,
      LeaveBalanceQuerySchema,
    );

    const summary = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // Resolve target employee
        let targetEmployeeId = requestedEmployeeId;
        if (!targetEmployeeId) {
          const emp = await employeeRepo.findByUserId(tx, user.id);
          if (!emp) {
            return null;
          }
          targetEmployeeId = emp.id;
        }

        // Authorization check
        const emp = await employeeRepo.findById(tx, targetEmployeeId);
        if (!emp) {
          return "NOT_FOUND";
        }

        const isSelf = emp.userId === user.id;
        const allowed =
          isSelf ||
          canOnEmployee(
            await resolvePolicyContext(c, tx),
            "leave.request.read",
            emp,
          );

        if (!allowed) {
          return "FORBIDDEN";
        }

        // The ledger is read once; every figure below is derived from it.
        const entries = await leaveRepo.getLedgerEntries(tx, targetEmployeeId);
        const balance = totalLedger(entries);
        // LEA-005: every figure is per leave type; untyped legacy entries
        // form their own "unassigned" bucket (leaveTypeId null).
        const balances = runningBalancesByLeaveType(entries);
        const types = new Map(
          (await leaveRepo.getLeaveTypes(tx)).map((t) => [t.id, t]),
        );
        const entitled = await leaveRepo.listPolicyLeaveTypeIds(
          tx,
          targetEmployeeId,
        );

        return {
          currentBalance: balance.currentBalance,
          totalAccrued: balance.totalAccrued,
          totalUsed: balance.totalUsed,
          totalCarryover: balance.totalCarryover,
          totalAdjustments: balance.totalAdjustments,
          totalExpired: balance.totalExpired,
          byType: balancesByLeaveType(entries).map((b) => {
            const type = b.leaveTypeId ? types.get(b.leaveTypeId) : undefined;
            return {
              ...b,
              leaveTypeName: type?.name ?? null,
              leaveTypeCode: type?.code ?? null,
              leaveTypeColor: type?.color ?? null,
              // An entitlement (the employee has a policy for the type);
              // other types only record days taken.
              entitled: b.leaveTypeId !== null && entitled.has(b.leaveTypeId),
            };
          }),
          entries: entries.map((e, index) => ({
            balanceAfter: balances[index],
            id: e.id,
            employeeId: e.employeeId,
            leaveTypeId: e.leaveTypeId,
            entryType: e.entryType,
            amount: e.amount,
            unit: e.unit,
            sourceRef: e.sourceRef,
            note: e.note,
            effectiveDate: e.effectiveDate,
            createdAt: e.createdAt.toISOString(),
          })),
        };
      },
    );

    if (summary === "NOT_FOUND" || summary === null) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Employee profile not found",
        code: "EMPLOYEE_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    if (summary === "FORBIDDEN") {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to view this balance",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(summary);
  });
}
