import { AppError, ConflictError } from "../errors/index.js";
import type { Hono } from "hono";
import type { Sql } from "postgres";
import { DecideTimeCorrectionSchema } from "@librehr/contracts";
import {
  TimeCorrectionRepository,
  TimeRepository,
  EmployeeRepository,
  AuditRepository,
  NotificationRepository,
  type TimeChainSigner,
} from "@librehr/db";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import {
  assertNotSelfApproval,
  canDecideCorrection,
} from "../policies/approvals.js";
import { resolvePolicyContext } from "../policies/context.js";
import { withUserTenant } from "../lib/with-user-tenant.js";
import { assertCorrectionNotInFuture } from "../lib/correction-time.js";
import type { TimeTrackingConfig } from "../lib/time-tracking-config.js";
import { queueTimeClocked } from "../lib/webhook-outbox.js";

/** POST /time/corrections/:id/decide (TIM-003), split out of time-corrections.ts. */
export function registerTimeCorrectionDecideRoute(
  router: Hono,
  sql: Sql,
  sign: TimeChainSigner,
  config: Pick<TimeTrackingConfig, "clockToleranceMs">,
) {
  const correctionRepo = new TimeCorrectionRepository();
  const timeRepo = new TimeRepository();
  const employeeRepo = new EmployeeRepository();
  const auditRepo = new AuditRepository();
  const notificationRepo = new NotificationRepository();

  // 3. POST /time/corrections/:id/decide - Approve or Reject correction
  router.post("/time/corrections/:id/decide", requireAuth, async (c) => {
    const user = c.get("user");
    const { id: correctionId } = parseParams(c, IdParamSchema, {
      detail: "Correction not found",
    });
    const body = await parseJsonBody(c, DecideTimeCorrectionSchema);

    const result = await withUserTenant(sql, user, async (tx) => {
      const corr = await correctionRepo.findById(tx, correctionId);
      if (!corr)
        throw new AppError({
          status: 404,
          title: "Not Found",
          code: "NOT_FOUND",
          detail: "Correction not found",
          includeRequestContext: false,
        });

      const targetEmp = await employeeRepo.findById(tx, corr.employeeId);
      if (!targetEmp)
        throw new AppError({
          status: 404,
          title: "Not Found",
          code: "NOT_FOUND",
          detail: "Correction not found",
          includeRequestContext: false,
        });

      const ctx = await resolvePolicyContext(c, tx);
      // TIM-003: nobody decides their own correction, admins included.
      assertNotSelfApproval(ctx, {
        employeeId: targetEmp.id,
        userId: targetEmp.userId,
      });
      if (!canDecideCorrection(ctx, targetEmp)) {
        throw new AppError({
          status: 403,
          title: "Forbidden",
          code: "FORBIDDEN",
          detail:
            "You do not have permission to approve/reject this correction",
          includeRequestContext: false,
        });
      }

      // Decided once: lock the row and re-read its status under the lock.
      if (
        (await correctionRepo.lockForDecision(tx, correctionId)) !== "pending"
      ) {
        throw new ConflictError({
          code: "ALREADY_DECIDED",
          detail: "This request has already been decided",
        });
      }

      const approverEmp = await employeeRepo.findByUserId(tx, user.id);
      const approverId = approverEmp ? approverEmp.id : user.id;

      let createdEventId: string | null = null;

      if (body.decision === "approve") {
        // Re-check the reference: rows stored before the create-time check
        // may name another employee's event or none at all, and approving
        // them would make resolveCorrections fail for this employee's
        // timesheet. Rejecting such a row stays possible.
        const refValid = corr.refEventId
          ? !!(await timeRepo.findEventForEmployee(
              tx,
              corr.refEventId,
              corr.employeeId,
            ))
          : corr.proposedEventType !== "correction";
        if (!refValid) {
          throw new ConflictError({
            code: "INVALID_REFERENCE",
            detail: "The correction references an invalid time event",
          });
        }

        assertCorrectionNotInFuture(
          corr.proposedOccurredAt,
          config.clockToleranceMs,
        );

        // The correction is a new event that references the original; the
        // original stays in the chain untouched (TIM-003).
        const createdEv = await timeRepo.appendEvent(tx, sign, {
          organizationId: user.organizationId,
          employeeId: corr.employeeId,
          eventType: corr.proposedEventType as
            | "clock_in"
            | "clock_out"
            | "break_start"
            | "break_end"
            | "correction",
          occurredAt: corr.proposedOccurredAt,
          source: "manual",
          actorId: user.id,
          refEventId: corr.refEventId,
          reason: `Approved correction: ${corr.reason}`,
        });

        createdEventId = createdEv.id;
        await queueTimeClocked(tx, createdEv);
      }

      const updated = await correctionRepo.updateDecision(tx, correctionId, {
        status: body.decision === "approve" ? "approved" : "rejected",
        approverId,
        decisionReason: body.reason,
        createdEventId,
      });

      await auditRepo.log(tx, {
        actorId: user.id,
        action: `time.correction.${body.decision}`,
        resourceType: "time_correction",
        resourceId: correctionId,
        // ADM-002: the reason is free text and may name people or health
        // details; it stays on the correction. Ids and a flag only here.
        metadata: {
          decision: body.decision,
          employeeId: corr.employeeId,
          hasReason: Boolean(body.reason?.trim()),
          createdEventId,
        },
      });

      // Notify employee
      if (targetEmp.userId) {
        await notificationRepo.create(tx, {
          userId: targetEmp.userId,
          title: `Time Correction ${body.decision === "approve" ? "Approved" : "Rejected"}`,
          body: `Your timesheet correction request was ${body.decision}d.`,
          category: "time_decision",
          link: "/time",
        });
      }

      return { correction: updated };
    });

    const { correction: u } = result;
    return c.json({
      id: u.id,
      employeeId: u.employeeId,
      employeeName: u.employeeName,
      refEventId: u.refEventId,
      proposedEventType: u.proposedEventType,
      proposedOccurredAt: u.proposedOccurredAt.toISOString(),
      reason: u.reason,
      status: u.status,
      approverId: u.approverId,
      approverName: u.approverName,
      decidedAt: u.decidedAt ? u.decidedAt.toISOString() : null,
      decisionReason: u.decisionReason,
      createdEventId: u.createdEventId,
      createdAt: u.createdAt.toISOString(),
    });
  });
}
