import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  createProblemDetails,
  CreateTimeCorrectionSchema,
  ListTimeCorrectionsQuerySchema,
  TIME_CORRECTIONS_MAX_PAGE_SIZE,
} from "@librehr/contracts";
import {
  TimeCorrectionRepository,
  TimeRepository,
  EmployeeRepository,
  AuditRepository,
  type TimeChainSigner,
} from "@librehr/db";
import { parseJsonBody, parseQuery } from "../lib/validate.js";
import { requireMatchingClockActor } from "../lib/clock-action-actor.js";
import { requireAuth } from "../middleware/auth.js";
import { ForbiddenError, NotFoundError } from "../errors/index.js";
import { permissionScope, roleContext } from "../policies/can.js";
import { toTimeCorrectionResponse } from "../lib/approval-items.js";
import { notifyCorrectionApprovers } from "../lib/personal-notice-dispatch.js";
import type { MailPort } from "../ports/mail.js";
import {
  inEmployeeFilter,
  resolvePolicyContext,
  scopedEmployeeFilter,
} from "../policies/context.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { assertCorrectionNotInFuture } from "../lib/correction-time.js";
import type { TimeTrackingConfig } from "../lib/time-tracking-config.js";
import { logInspectorRead } from "../lib/inspector-access.js";
import { registerTimeCorrectionDecideRoute } from "./time-correction-decide-route.js";
export function createTimeCorrectionRoutes(
  sql: Sql,
  options: {
    sign: TimeChainSigner;
    /** Retained for route compatibility; notice delivery is handled by the worker. */
    mailPort?: MailPort | undefined;
    /** Absolute links in emails; without it no email is sent. */
    appUrl?: string | undefined;
    /** Clock tolerance: how far ahead of now a corrected time may lie. */
    config: Pick<TimeTrackingConfig, "clockToleranceMs">;
  },
) {
  const router = new Hono();
  const correctionRepo = new TimeCorrectionRepository();
  const timeRepo = new TimeRepository();
  const employeeRepo = new EmployeeRepository();
  const auditRepo = new AuditRepository();

  // 1. GET /time/corrections - List proposed corrections
  router.get("/time/corrections", requireAuth, async (c) => {
    const user = c.get("user");
    const {
      employeeId: requestedEmpId,
      status,
      page = 1,
      pageSize = TIME_CORRECTIONS_MAX_PAGE_SIZE,
    } = parseQuery(c, ListTimeCorrectionsQuerySchema);

    const items = await withUserTenant(sql, user, async (tx) => {
      // Managers see their own and their direct reports' corrections only.
      const filter = scopedEmployeeFilter(
        await resolvePolicyContext(c, tx),
        "time.record.read",
        requestedEmpId,
      );
      // Scope in SQL, so a page holds only rows the caller may see.
      const rows = await correctionRepo.list(tx, {
        employeeId: filter.employeeId,
        employeeIds: filter.allowed === "all" ? undefined : [...filter.allowed],
        status,
        page: { limit: pageSize, offset: (page - 1) * pageSize },
      });
      const visible = rows.filter((r) =>
        inEmployeeFilter(filter, r.employeeId),
      );
      await logInspectorRead(auditRepo, tx, user, {
        action: "inspector.time_corrections_access",
        resourceType: "time_correction",
        metadata: {
          employeeId: requestedEmpId ?? null,
          status: status ?? null,
          count: visible.length,
        },
        subjectEmployeeIds: visible.map((r) => r.employeeId),
      });
      return visible;
    });

    return c.json(items.map(toTimeCorrectionResponse));
  });

  // 2. POST /time/corrections - Submit a forgotten clocking correction
  router.post("/time/corrections", requireAuth, async (c) => {
    const user = c.get("user");
    if (!permissionScope(roleContext(user), "time.clock")) {
      throw new ForbiddenError({
        detail: "You cannot submit a time correction",
      });
    }
    const data = await parseJsonBody(c, CreateTimeCorrectionSchema);
    requireMatchingClockActor(user, data.expectedActor);
    assertCorrectionNotInFuture(
      new Date(data.proposedOccurredAt),
      options.config.clockToleranceMs,
    );

    // NOT-001 (a): approvers are those `/v1/approvals/pending` lists this
    // correction to. Notices and mail go out only when this request created it,
    // so a replayed request notifies nobody again.
    const created = await withUserTenant(sql, user, async (tx) => {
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
        await notifyCorrectionApprovers(tx, {
          employeeId: emp.id,
          employeeName: `${emp.firstName} ${emp.lastName}`,
          occurredAt: corr.correction.proposedOccurredAt,
          appUrl: options.appUrl,
        });
      }

      return corr;
    });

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

  registerTimeCorrectionDecideRoute(router, sql, options.sign, options.config);

  return router;
}
