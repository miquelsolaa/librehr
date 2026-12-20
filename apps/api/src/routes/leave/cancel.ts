import { AppError } from "../../errors/index.js";
// POST /leave/requests/:id/cancel (LEA-004).
import type { Hono } from "hono";
import {} from "@librehr/db";
import { requireAuth } from "../../middleware/auth.js";
import { ConflictError } from "../../errors/index.js";
import { can, roleContext } from "../../policies/can.js";
import { businessToday } from "../../lib/business-date.js";
import { IdParamSchema, parseParams } from "../../lib/validate.js";
import { queueWebhookEvent } from "../../lib/webhook-outbox.js";
import type { LeaveRouteDeps } from "./shared.js";

import { withUserTenant } from "../../lib/with-user-tenant.js";
export function registerLeaveCancelRoute(router: Hono, deps: LeaveRouteDeps) {
  const { sql, leaveRepo, employeeRepo, auditRepo } = deps;

  // 7. POST /leave/requests/:id/cancel - Cancel request (appends compensating reversal if approved)
  router.post("/leave/requests/:id/cancel", requireAuth, async (c) => {
    const user = c.get("user");
    const { id: requestId } = parseParams(c, IdParamSchema, {
      detail: "Leave request not found",
      code: "REQUEST_NOT_FOUND",
    });

    const result = await withUserTenant(sql, user, async (tx) => {
      const req = await leaveRepo.getLeaveRequestById(tx, requestId);
      if (!req)
        throw new AppError({
          status: 404,
          title: "Not Found",
          code: "REQUEST_NOT_FOUND",
          detail: "Leave request not found",
          includeRequestContext: false,
        });

      const currentEmp = await employeeRepo.findByUserId(tx, user.id);
      const isSelf = currentEmp && currentEmp.id === req.employeeId;
      // Cancelling someone else's request is an organization-wide
      // approver action, never a reports-scoped one.
      const approvesAll = can(roleContext(user), "leave.request.approve");

      if (!isSelf && !approvesAll) {
        throw new AppError({
          status: 403,
          title: "Forbidden",
          code: "FORBIDDEN",
          detail: "You do not have permission to cancel this request",
          includeRequestContext: false,
        });
      }

      // "Started" is judged on today in the employee's location zone.
      const owner = isSelf
        ? currentEmp
        : await employeeRepo.findById(tx, req.employeeId);
      const today = await businessToday(c, tx, owner?.locationId);

      // LEA-004: cancelling approved leave that has started hands back
      // days already taken. The requester cannot do that alone, whatever
      // their role (same rule as self-approval): it takes an
      // organization-wide approver who is not the requester. A pending
      // request was never booked, so its owner may always withdraw it.
      // The status is read under the row lock: a request approved a
      // moment ago is judged as approved.
      if (
        isSelf &&
        req.startDate <= today &&
        (await leaveRepo.lockForDecision(tx, requestId)) === "approved"
      ) {
        throw new ConflictError({
          code: "LEAVE_ALREADY_STARTED",
          detail:
            "Leave that has already started can only be cancelled by an approver",
        });
      }

      // The repository locks the row and re-reads its status, so a
      // concurrent cancel or decision is seen here. Anything unexpected
      // (database, audit) propagates to the 500 handler, which hides it.
      const outcome = await leaveRepo.cancelLeaveRequest(tx, requestId);
      if (!outcome.ok) {
        if (outcome.reason === "NOT_FOUND") {
          throw new AppError({
            status: 404,
            title: "Not Found",
            code: "REQUEST_NOT_FOUND",
            detail: "Leave request not found",
            includeRequestContext: false,
          });
        }
        throw new ConflictError({
          code: "INVALID_REQUEST_STATE",
          detail: "This request can no longer be cancelled",
        });
      }
      const cancelled = outcome.request;

      await auditRepo.log(tx, {
        actorId: user.id,
        action: "leave.request.cancel",
        resourceType: "leave_request",
        resourceId: requestId,
        metadata: {
          previousStatus: req.status,
          reversalLedgerEntryId: cancelled.reversalLedgerEntryId,
        },
      });
      // Withdrawn or cancelled, same event; ids only (no type or dates).
      await queueWebhookEvent(tx, "leave.cancelled", {
        leaveRequestId: cancelled.id,
        employeeId: cancelled.employeeId,
      });

      return { request: cancelled };
    });

    const { request: cancelled } = result;
    return c.json({
      id: cancelled.id,
      employeeId: cancelled.employeeId,
      employeeName: cancelled.employeeName ?? "",
      leaveTypeId: cancelled.leaveTypeId,
      leaveTypeName: cancelled.leaveTypeName ?? "",
      leaveTypeCode: cancelled.leaveTypeCode ?? "",
      leaveTypeColor: cancelled.leaveTypeColor ?? "#3b82f6",
      startDate: cancelled.startDate,
      endDate: cancelled.endDate,
      halfDayStart: cancelled.halfDayStart,
      halfDayEnd: cancelled.halfDayEnd,
      workingDays: cancelled.workingDays,
      status: cancelled.status,
      notes: cancelled.notes,
      approverId: cancelled.approverId,
      approverName: cancelled.approverName,
      decidedAt: cancelled.decidedAt ? cancelled.decidedAt.toISOString() : null,
      decisionReason: cancelled.decisionReason,
      createdAt: cancelled.createdAt.toISOString(),
    });
  });
}
