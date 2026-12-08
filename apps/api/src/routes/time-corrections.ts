import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  CreateTimeCorrectionSchema,
  DecideTimeCorrectionSchema,
  ListTimeCorrectionsQuerySchema,
} from "@librehr/contracts";
import {
  withTenant,
  TimeCorrectionRepository,
  TimeRepository,
  EmployeeRepository,
  AuditRepository,
  NotificationRepository,
  type TimeChainSigner,
} from "@librehr/db";
import {
  IdParamSchema,
  parseJsonBody,
  parseParams,
  parseQuery,
} from "../lib/validate.js";
import { requireMatchingClockActor } from "../lib/clock-action-actor.js";
import { requireAuth } from "../middleware/auth.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../errors/index.js";
import {
  assertNotSelfApproval,
  canDecideCorrection,
} from "../policies/approvals.js";
import { permissionScope, roleContext } from "../policies/can.js";
import { toTimeCorrectionResponse } from "../lib/approval-items.js";
import { deliverNotices } from "../lib/notice-mail.js";
import {
  notifyCorrectionApprovers,
  type OutboundNotice,
} from "../lib/personal-notice-dispatch.js";
import type { MailPort } from "../ports/mail.js";
import {
  inEmployeeFilter,
  resolvePolicyContext,
  scopedEmployeeFilter,
} from "../policies/context.js";

export function createTimeCorrectionRoutes(
  sql: Sql,
  options: {
    sign: TimeChainSigner;
    /** NOT-001: mail for approvers; absent in tests without SMTP. */
    mailPort?: MailPort | undefined;
    /** Absolute links in emails; without it no email is sent. */
    appUrl?: string | undefined;
  },
) {
  const router = new Hono();
  const correctionRepo = new TimeCorrectionRepository();
  const timeRepo = new TimeRepository();
  const employeeRepo = new EmployeeRepository();
  const auditRepo = new AuditRepository();
  const notificationRepo = new NotificationRepository();

  // 1. GET /time/corrections - List proposed corrections
  router.get("/time/corrections", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { employeeId: requestedEmpId, status } = parseQuery(
      c,
      ListTimeCorrectionsQuerySchema,
    );

    const items = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // Managers see their own and their direct reports' corrections only.
        const filter = scopedEmployeeFilter(
          await resolvePolicyContext(c, tx),
          "time.record.read",
          requestedEmpId,
        );
        const rows = await correctionRepo.list(tx, {
          employeeId: filter.employeeId,
          status,
        });
        return rows.filter((r) => inEmployeeFilter(filter, r.employeeId));
      },
    );

    return c.json(items.map(toTimeCorrectionResponse));
  });

  // 2. POST /time/corrections - Submit a forgotten clocking correction
  router.post("/time/corrections", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    if (!permissionScope(roleContext(user), "time.clock")) {
      throw new ForbiddenError({
        detail: "You cannot submit a time correction",
      });
    }
    const data = await parseJsonBody(c, CreateTimeCorrectionSchema);
    requireMatchingClockActor(user, data.expectedActor);

    // NOT-001 (a): approvers are those `/v1/approvals/pending` lists this
    // correction to. Notices and mail go out only when this request created it,
    // so a replayed request notifies nobody again.
    let outbound: OutboundNotice[] = [];
    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const emp = await employeeRepo.findByUserId(tx, user.id);
        if (!emp) return null;

        // TIM-003: only the caller's own events can be corrected. A foreign
        // tenant's, a colleague's and an unknown id get the same 404.
        if (
          data.refEventId &&
          !(await timeRepo.findEventForEmployee(tx, data.refEventId, emp.id))
        ) {
          throw new NotFoundError({
            code: "REF_EVENT_NOT_FOUND",
            detail: "Referenced time event not found",
          });
        }

        // A replayed request (offline punch, lost response) returns the
        // stored one and does not notify the approver again.
        const corr = await correctionRepo.createOnce(tx, {
          employeeId: emp.id,
          refEventId: data.refEventId,
          proposedEventType: data.proposedEventType,
          proposedOccurredAt: new Date(data.proposedOccurredAt),
          reason: data.reason,
        });

        if (corr.created) {
          outbound = await notifyCorrectionApprovers(tx, {
            employeeId: emp.id,
            employeeName: `${emp.firstName} ${emp.lastName}`,
            occurredAt: corr.correction.proposedOccurredAt,
            appUrl: options.appUrl,
          });
        }

        return corr;
      },
    );

    await deliverNotices(options.mailPort, outbound);

    if (!created) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Employee profile required",
        code: "EMPLOYEE_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    const { correction: row } = created;
    return c.json(
      {
        id: row.id,
        employeeId: row.employeeId,
        refEventId: row.refEventId,
        proposedEventType: row.proposedEventType,
        proposedOccurredAt: row.proposedOccurredAt.toISOString(),
        reason: row.reason,
        status: row.status,
        approverId: row.approverId,
        decidedAt: row.decidedAt?.toISOString() ?? null,
        decisionReason: row.decisionReason,
        createdEventId: row.createdEventId,
        createdAt: row.createdAt.toISOString(),
      },
      created.created ? 201 : 200,
    );
  });

  // 3. POST /time/corrections/:id/decide - Approve or Reject correction
  router.post("/time/corrections/:id/decide", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id: correctionId } = parseParams(c, IdParamSchema, {
      detail: "Correction not found",
    });
    const body = await parseJsonBody(c, DecideTimeCorrectionSchema);

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const corr = await correctionRepo.findById(tx, correctionId);
        if (!corr) return { error: "NOT_FOUND" as const };

        const targetEmp = await employeeRepo.findById(tx, corr.employeeId);
        if (!targetEmp) return { error: "NOT_FOUND" as const };

        const ctx = await resolvePolicyContext(c, tx);
        // TIM-003: nobody decides their own correction, admins included.
        assertNotSelfApproval(ctx, {
          employeeId: targetEmp.id,
          userId: targetEmp.userId,
        });
        if (!canDecideCorrection(ctx, targetEmp)) {
          return { error: "FORBIDDEN" as const };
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

          // The correction is a new event that references the original; the
          // original stays in the chain untouched (TIM-003).
          const createdEv = await timeRepo.appendEvent(tx, options.sign, {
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
          metadata: {
            decision: body.decision,
            reason: body.reason ?? null,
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
      },
    );

    if ("error" in result) {
      if (result.error === "NOT_FOUND") {
        const problem = createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "Correction not found",
          code: "NOT_FOUND",
        });
        return c.json(problem, 404, {
          "Content-Type": "application/problem+json",
        });
      }
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to approve/reject this correction",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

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

  return router;
}
