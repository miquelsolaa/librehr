// What follows the insert of a new leave request (LEA-001, LEA-004, NOT-001):
// automatic approval, notices, webhooks and the audit trail.
import type { Context } from "hono";
import type { AuthUser } from "@librehr/contracts";
import {
  type LeaveRequestRow,
  type TenantTx,
  AuditRepository,
  EmployeeRepository,
  LeaveRepository,
  NotificationRepository,
} from "@librehr/db";
import { businessToday } from "./business-date.js";
import {
  notifyLeaveApprovers,
  notifyLeaveDecision,
} from "./leave-notice-dispatch.js";
import { queueWebhookEvent } from "./webhook-outbox.js";
import type { ScopedEmployee } from "../policies/context.js";

const auditRepo = new AuditRepository();
const employeeRepo = new EmployeeRepository();
const leaveRepo = new LeaveRepository();
const notificationRepo = new NotificationRepository();

export interface SubmittedLeave {
  c: Context;
  user: AuthUser;
  request: LeaveRequestRow;
  employee: ScopedEmployee & { firstName: string; lastName: string };
  /** False: the leave type needs no approval, so it is approved now. */
  requiresApproval: boolean;
  /** Where the request's holidays came from (finding 21). */
  holidaySource: "calendar" | "statutory";
  appUrl: string | undefined;
}

/**
 * Runs after the request row is inserted, in the same transaction and under
 * the same per-employee lock.
 *
 * A request whose leave type requires no approval is approved here (no
 * approver; its usage is appended to the ledger like any approval), so it
 * never waits in an approval inbox and approvers are not asked to decide it.
 * When someone else submitted it, the employee is told it was approved.
 *
 * The audit entries come last: the organization's audit lock (0078) is then
 * held only for the inserts, not while notices are worked out.
 */
export async function completeLeaveSubmission(
  tx: TenantTx,
  input: SubmittedLeave,
): Promise<LeaveRequestRow> {
  const { request, employee, user } = input;
  const autoApproved = !input.requiresApproval;
  const result = autoApproved
    ? await leaveRepo.approveLeaveRequest(tx, request.id, null)
    : request;
  const ids = { leaveRequestId: request.id, employeeId: employee.id };
  await queueWebhookEvent(tx, "leave.requested", ids);
  if (autoApproved) await queueWebhookEvent(tx, "leave.approved", ids);

  if (autoApproved) {
    if (employee.userId && employee.userId !== user.id) {
      await notificationRepo.create(tx, {
        userId: employee.userId,
        title: "Leave Request Approved",
        body: `Your leave request for ${request.startDate} to ${request.endDate} has been approved.`,
        category: "leave_decision",
        link: "/time-off",
      });
      await notifyLeaveDecision(tx, {
        employee,
        decision: "approve",
        startDate: request.startDate,
        endDate: request.endDate,
        appUrl: input.appUrl,
      });
    }
  } else {
    await notifyDecider(tx, input);
  }

  await auditRepo.log(tx, {
    actorId: user.id,
    action: "leave.request.create",
    resourceType: "leave_request",
    resourceId: request.id,
    metadata: {
      employeeId: employee.id,
      startDate: request.startDate,
      endDate: request.endDate,
      workingDays: request.workingDays,
      holidayCalendar: input.holidaySource,
    },
  });
  if (autoApproved) {
    await auditRepo.log(tx, {
      actorId: user.id,
      action: "leave.request.approve",
      resourceType: "leave_request",
      resourceId: request.id,
      metadata: {
        decision: "approve",
        employeeId: employee.id,
        automatic: true,
      },
    });
  }
  return result;
}

/** In-app notice to the manager and NOT-001 email to every approver. */
async function notifyDecider(tx: TenantTx, input: SubmittedLeave) {
  const { request, employee } = input;
  const employeeName = `${employee.firstName} ${employee.lastName}`;
  if (employee.managerId) {
    const managerEmp = await employeeRepo.findById(tx, employee.managerId);
    if (managerEmp?.userId) {
      await notificationRepo.create(tx, {
        userId: managerEmp.userId,
        title: "New Leave Request",
        body: `${employeeName} requested ${request.workingDays} day(s) off (${request.startDate} to ${request.endDate}).`,
        category: "leave_request",
        link: "/approvals",
      });
    }
  }
  await notifyLeaveApprovers(tx, {
    employee,
    employeeName,
    startDate: request.startDate,
    endDate: request.endDate,
    today: await businessToday(input.c, tx),
    appUrl: input.appUrl,
  });
}
