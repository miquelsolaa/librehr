import { AppError } from "../../errors/index.js";
// POST /leave/requests/:id/decide (LEA-004, LEA-008).
import type { Hono } from "hono";
import {
  createProblemDetails,
  DecideLeaveRequestSchema,
  hasDecisionReason,
} from "@librehr/contracts";
import {} from "@librehr/db";
import { requireAuth } from "../../middleware/auth.js";
import { ConflictError, ValidationError } from "../../errors/index.js";
import {
  assertNotSelfApproval,
  canDecideLeave,
  canSelfApproveLeave,
  isOwnRequest,
  loadDelegatedManagerIds,
} from "../../policies/approvals.js";
import { canOnEmployee, resolvePolicyContext } from "../../policies/context.js";
import { businessToday } from "../../lib/business-date.js";
import { notifyLeaveDecision } from "../../lib/leave-notice-dispatch.js";
import { checkApprovalBalance } from "../../lib/leave-balance-check.js";
import { IdParamSchema, parseParams } from "../../lib/validate.js";
import type { LeaveRouteDeps } from "./shared.js";

import { withUserTenant } from "../../lib/with-user-tenant.js";
import { queueWebhookEvent } from "../../lib/webhook-outbox.js";
export function registerLeaveDecideRoute(router: Hono, deps: LeaveRouteDeps) {
  const { sql, leaveRepo, employeeRepo, notificationRepo, auditRepo, options } =
    deps;

  // 6. POST /leave/requests/:id/decide - Approve or Reject request
  router.post("/leave/requests/:id/decide", requireAuth, async (c) => {
    const user = c.get("user");
    const { id: requestId } = parseParams(c, IdParamSchema, {
      detail: "Leave request not found",
      code: "REQUEST_NOT_FOUND",
    });
    const body = await c.req.json().catch(() => null);
    const parsed = DecideLeaveRequestSchema.safeParse(body);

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

      const targetEmp = await employeeRepo.findById(tx, req.employeeId);
      if (!targetEmp)
        throw new AppError({
          status: 404,
          title: "Not Found",
          code: "REQUEST_NOT_FOUND",
          detail: "Leave request not found",
          includeRequestContext: false,
        });

      const ctx = await resolvePolicyContext(c, tx);
      const subject = { employeeId: targetEmp.id, userId: targetEmp.userId };
      // LEA-004: nobody decides their own request, admins and delegates
      // included, unless they are the only one who could approve it: then
      // they may approve (never reject) with a reason, audited separately.
      // Checked first so the caller gets the specific reason.
      const selfApproval =
        isOwnRequest(ctx, subject) &&
        parsed.data.decision === "approve" &&
        (await canSelfApproveLeave(
          tx,
          ctx,
          targetEmp,
          await businessToday(c, tx),
        ));
      if (!selfApproval) assertNotSelfApproval(ctx, subject);
      if (selfApproval && !hasDecisionReason(parsed.data.reason)) {
        throw new ValidationError({
          code: "SELF_APPROVAL_REASON_REQUIRED",
          detail: "Approving your own request requires a reason",
          issues: [{ field: "reason", message: "Required" }],
        });
      }

      // LEA-008: delegations only matter when the role itself does not
      // allow the decision, so they are loaded lazily.
      let delegatedManagerIds: string[] = [];
      if (
        !selfApproval &&
        !canOnEmployee(ctx, "leave.request.approve", targetEmp) &&
        ctx.employeeId &&
        targetEmp.managerId
      ) {
        const today = await businessToday(c, tx);
        delegatedManagerIds = await loadDelegatedManagerIds(
          tx,
          ctx.employeeId,
          today,
        );
      }

      if (
        !selfApproval &&
        !canDecideLeave(ctx, targetEmp, delegatedManagerIds)
      ) {
        throw new AppError({
          status: 403,
          title: "Forbidden",
          code: "FORBIDDEN",
          detail: "You do not have permission to approve/reject this request",
          includeRequestContext: false,
        });
      }

      // Same lock order as submission (employee, then row): an approval
      // and a new request of one employee never interleave (LEA-004).
      await leaveRepo.lockEmployeeRequests(tx, req.employeeId);
      // Decided once: lock the row and re-read its status under the lock.
      if ((await leaveRepo.lockForDecision(tx, requestId)) !== "pending") {
        throw new ConflictError({
          code: "ALREADY_DECIDED",
          detail: "This request has already been decided",
        });
      }
      // LEA-004: an overdraw is flagged; the approver may confirm it.
      const shortfallDays =
        parsed.data.decision === "approve"
          ? await checkApprovalBalance(c, tx, {
              employeeId: req.employeeId,
              locationId: targetEmp.locationId,
              leaveTypeId: req.leaveTypeId,
              workingDays: req.workingDays,
              acknowledged: parsed.data.acknowledgeInsufficientBalance === true,
            })
          : null;

      // The same employee the checks above used (policy context).
      const approverId = ctx.employeeId ?? req.employeeId;

      let updated;
      if (parsed.data.decision === "approve") {
        updated = await leaveRepo.approveLeaveRequest(
          tx,
          requestId,
          approverId,
          parsed.data.reason,
        );
      } else {
        updated = await leaveRepo.rejectLeaveRequest(
          tx,
          requestId,
          approverId,
          parsed.data.reason,
        );
      }

      // An acknowledged overdraw is audited as a number, no free text.
      const overdraw =
        shortfallDays === null
          ? {}
          : { balanceOverdrawAcknowledged: true, shortfallDays };

      // Audit log. A self-approval gets its own action and carries ids
      // only (ADM-002); the reason stays on the request itself.
      await auditRepo.log(
        tx,
        selfApproval
          ? {
              actorId: user.id,
              action: "leave.request.self_approve",
              resourceType: "leave_request",
              resourceId: requestId,
              metadata: {
                decision: "approve",
                employeeId: targetEmp.id,
                ...overdraw,
              },
            }
          : {
              actorId: user.id,
              action: `leave.request.${parsed.data.decision}`,
              resourceType: "leave_request",
              resourceId: requestId,
              // Ids and categories only (ADM-002): the reason text stays
              // on the request.
              metadata: {
                decision: parsed.data.decision,
                employeeId: targetEmp.id,
                hasReason: hasDecisionReason(parsed.data.reason),
                ...overdraw,
              },
            },
      );

      await queueWebhookEvent(
        tx,
        parsed.data.decision === "approve"
          ? "leave.approved"
          : "leave.rejected",
        { leaveRequestId: requestId, employeeId: targetEmp.id },
      );

      // Notify employee
      if (targetEmp.userId) {
        await notificationRepo.create(tx, {
          userId: targetEmp.userId,
          title: `Leave Request ${parsed.data.decision === "approve" ? "Approved" : "Rejected"}`,
          body: `Your leave request for ${req.startDate} to ${req.endDate} has been ${parsed.data.decision}d.`,
          category: "leave_decision",
          link: `/time-off`,
        });
      }

      // NOT-001: queue the requester’s decision email in the transaction.
      await notifyLeaveDecision(tx, {
        employee: targetEmp,
        decision: parsed.data.decision,
        startDate: req.startDate,
        endDate: req.endDate,
        appUrl: options.appUrl,
      });
      return updated;
    });

    const updated = result;
    return c.json({
      id: updated.id,
      employeeId: updated.employeeId,
      employeeName: updated.employeeName ?? "",
      leaveTypeId: updated.leaveTypeId,
      leaveTypeName: updated.leaveTypeName ?? "",
      leaveTypeCode: updated.leaveTypeCode ?? "",
      leaveTypeColor: updated.leaveTypeColor ?? "#3b82f6",
      startDate: updated.startDate,
      endDate: updated.endDate,
      halfDayStart: updated.halfDayStart,
      halfDayEnd: updated.halfDayEnd,
      workingDays: updated.workingDays,
      status: updated.status,
      notes: updated.notes,
      approverId: updated.approverId,
      approverName: updated.approverName,
      decidedAt: updated.decidedAt ? updated.decidedAt.toISOString() : null,
      decisionReason: updated.decisionReason,
      createdAt: updated.createdAt.toISOString(),
    });
  });
}
