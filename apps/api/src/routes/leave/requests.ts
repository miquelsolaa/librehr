// GET/POST /leave/requests: listing and submission (LEA-003, LEA-004, LEA-007).
import type { Hono } from "hono";
import {
  createProblemDetails,
  CreateLeaveRequestSchema,
  ListLeaveRequestsQuerySchema,
  LEAVE_REQUESTS_MAX_PAGE_SIZE,
} from "@librehr/contracts";
import {} from "@librehr/db";
import { requireAuth } from "../../middleware/auth.js";
import { ForbiddenError } from "../../errors/index.js";
import { permissionScope, roleContext } from "../../policies/can.js";
import { toLeaveRequestResponse } from "../../lib/approval-items.js";
import { parseQuery } from "../../lib/validate.js";
import type { LeaveRouteDeps } from "./shared.js";
import { submitLeaveRequest } from "../../lib/leave-request-submission.js";

import { withUserTenant } from "../../lib/with-user-tenant.js";
export function registerLeaveRequestRoutes(router: Hono, deps: LeaveRouteDeps) {
  const { sql, leaveRepo, employeeRepo, options } = deps;

  // 4. GET /leave/requests - List requests (filtered by scope)
  router.get("/leave/requests", requireAuth, async (c) => {
    const user = c.get("user");
    const {
      employeeId: requestedEmployeeId,
      mine,
      status,
      year,
      page = 1,
      pageSize = LEAVE_REQUESTS_MAX_PAGE_SIZE,
    } = parseQuery(c, ListLeaveRequestsQuerySchema);

    const result = await withUserTenant(sql, user, async (tx) => {
      const currentEmp = await employeeRepo.findByUserId(tx, user.id);
      // Organization scope lists everyone; reports scope the caller and
      // their direct reports; anything narrower only the caller's own.
      const scope = permissionScope(roleContext(user), "leave.request.read");
      const orgWide = scope === "organization";
      const reports = scope === "reports";

      // mine: the caller's own requests only, whatever the role; nobody's
      // when the account has no employee profile.
      if ((mine || !orgWide) && !currentEmp) return [];
      const ownOnly = mine || (!orgWide && !reports);
      return leaveRepo.getLeaveRequests(tx, {
        employeeId: ownOnly ? currentEmp?.id : requestedEmployeeId,
        managerEmployeeId: reports && !mine ? currentEmp?.id : undefined,
        status,
        year,
        // Never the whole table: a page, newest start date first.
        page: { limit: pageSize, offset: (page - 1) * pageSize },
      });
    });

    return c.json(result.map(toLeaveRequestResponse));
  });

  // 5. POST /leave/requests - Submit a leave request
  router.post("/leave/requests", requireAuth, async (c) => {
    const user = c.get("user");
    if (!permissionScope(roleContext(user), "leave.request.create")) {
      throw new ForbiddenError({ detail: "You cannot create leave requests" });
    }
    const body = await c.req.json().catch(() => null);
    const parsed = CreateLeaveRequestSchema.safeParse(body);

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

    const reqData = parsed.data;

    const result = await withUserTenant(sql, user, async (tx) =>
      submitLeaveRequest(tx, {
        c,
        user,
        reqData,
        appUrl: options.appUrl,
      }),
    );

    const { request: newReq } = result;
    return c.json(
      {
        id: newReq.id,
        employeeId: newReq.employeeId,
        employeeName: newReq.employeeName ?? "",
        leaveTypeId: newReq.leaveTypeId,
        leaveTypeName: newReq.leaveTypeName ?? "",
        leaveTypeCode: newReq.leaveTypeCode ?? "",
        leaveTypeColor: newReq.leaveTypeColor ?? "#3b82f6",
        startDate: newReq.startDate,
        endDate: newReq.endDate,
        halfDayStart: newReq.halfDayStart,
        halfDayEnd: newReq.halfDayEnd,
        workingDays: newReq.workingDays,
        status: newReq.status,
        notes: newReq.notes,
        approverId: newReq.approverId,
        approverName: newReq.approverName,
        decidedAt: newReq.decidedAt ? newReq.decidedAt.toISOString() : null,
        decisionReason: newReq.decisionReason,
        createdAt: newReq.createdAt.toISOString(),
      },
      201,
    );
  });
}
