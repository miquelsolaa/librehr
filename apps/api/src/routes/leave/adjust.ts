import { legacyRouteError } from "../../lib/legacy-route-error.js";
// POST /leave/adjust: HR balance adjustment (LEA-010).
import type { Hono } from "hono";
import {
  createProblemDetails,
  AdjustBalanceRequestSchema,
} from "@librehr/contracts";
import {} from "@librehr/db";
import { requireAuth } from "../../middleware/auth.js";
import { can } from "../../policies/can.js";
import { businessToday } from "../../lib/business-date.js";
import type { LeaveRouteDeps } from "./shared.js";

import { withUserTenant } from "../../lib/with-user-tenant.js";
export function registerLeaveAdjustRoute(router: Hono, deps: LeaveRouteDeps) {
  const { sql, leaveRepo, employeeRepo, auditRepo } = deps;

  // 8. POST /leave/adjust - Direct HR balance adjustment (LEA-010)
  router.post("/leave/adjust", requireAuth, async (c) => {
    const user = c.get("user");

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "employee.write",
    );

    if (!allowed) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "Only HR administrators can adjust leave balances",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const body = await c.req.json().catch(() => null);
    const parsed = AdjustBalanceRequestSchema.safeParse(body);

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

    const entry = await withUserTenant(sql, user, async (tx) => {
      const emp = await employeeRepo.findById(tx, parsed.data.employeeId);
      if (!emp)
        throw legacyRouteError(
          404,
          "Not Found",
          "EMPLOYEE_NOT_FOUND",
          "Employee not found",
        );
      const { leaveTypeId } = parsed.data;
      if (
        leaveTypeId !== null &&
        !(await leaveRepo.findLeaveTypeById(tx, leaveTypeId))
      ) {
        throw legacyRouteError(
          404,
          "Not Found",
          "LEAVE_TYPE_NOT_FOUND",
          "Leave type not found",
        );
      }

      const ledger = await leaveRepo.appendLedgerEntry(tx, {
        employeeId: parsed.data.employeeId,
        leaveTypeId,
        entryType: "adjustment",
        amount: parsed.data.amount,
        unit: "days",
        note: parsed.data.note,
        effectiveDate:
          parsed.data.effectiveDate ??
          (await businessToday(c, tx, emp.locationId)),
      });

      await auditRepo.log(tx, {
        actorId: user.id,
        action: "leave.balance.adjust",
        resourceType: "leave_ledger",
        resourceId: ledger.id,
        // The mandatory note (LEA-010) is on the ledger entry this audit
        // entry points at; free text stays out of the audit log.
        metadata: {
          employeeId: parsed.data.employeeId,
          leaveTypeId,
          amount: parsed.data.amount,
        },
      });

      return ledger;
    });

    return c.json(
      {
        id: entry.id,
        employeeId: entry.employeeId,
        leaveTypeId: entry.leaveTypeId,
        entryType: entry.entryType,
        amount: entry.amount,
        unit: entry.unit,
        sourceRef: entry.sourceRef,
        note: entry.note,
        effectiveDate: entry.effectiveDate,
        createdAt: entry.createdAt.toISOString(),
      },
      201,
    );
  });
}
