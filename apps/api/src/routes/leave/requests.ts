// GET/POST /leave/requests: listing and submission (LEA-003, LEA-004, LEA-007).
import type { Hono } from "hono";
import {
  type AuthUser,
  createProblemDetails,
  CreateLeaveRequestSchema,
  ListLeaveRequestsQuerySchema,
  LEAVE_REQUESTS_MAX_PAGE_SIZE,
} from "@librehr/contracts";
import { withTenant } from "@librehr/db";
import { requireAuth } from "../../middleware/auth.js";
import { ForbiddenError } from "../../errors/index.js";
import { permissionScope, roleContext } from "../../policies/can.js";
import { toLeaveRequestResponse } from "../../lib/approval-items.js";
import { deliverNotices } from "../../lib/notice-mail.js";
import { parseQuery } from "../../lib/validate.js";
import type { LeaveRouteDeps } from "./shared.js";
import { submitLeaveRequest } from "../../lib/leave-request-submission.js";

export function registerLeaveRequestRoutes(router: Hono, deps: LeaveRouteDeps) {
  const { sql, leaveRepo, employeeRepo, mailPort, options } = deps;

  // 4. GET /leave/requests - List requests (filtered by scope)
  router.get("/leave/requests", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const {
      employeeId: requestedEmployeeId,
      status,
      year,
      page = 1,
      pageSize = LEAVE_REQUESTS_MAX_PAGE_SIZE,
    } = parseQuery(c, ListLeaveRequestsQuerySchema);

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const currentEmp = await employeeRepo.findByUserId(tx, user.id);
        // Organization scope lists everyone; reports scope the caller and
        // their direct reports; anything narrower only the caller's own.
        const scope = permissionScope(roleContext(user), "leave.request.read");
        const orgWide = scope === "organization";
        const reports = scope === "reports";

        if (!orgWide && !currentEmp) return [];
        return leaveRepo.getLeaveRequests(tx, {
          employeeId: orgWide || reports ? requestedEmployeeId : currentEmp?.id,
          managerEmployeeId: reports ? currentEmp?.id : undefined,
          status,
          year,
          // Never the whole table: a page, newest start date first.
          page: { limit: pageSize, offset: (page - 1) * pageSize },
        });
      },
    );

    return c.json(result.map(toLeaveRequestResponse));
  });

  // 5. POST /leave/requests - Submit a leave request
  router.post("/leave/requests", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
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

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) =>
        submitLeaveRequest(tx, {
          c,
          user,
          reqData,
          appUrl: options.appUrl,
        }),
    );

    if ("error" in result) {
      if (result.error === "FORBIDDEN") {
        const problem = createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Cannot request leave on behalf of another employee",
          code: "FORBIDDEN",
        });
        return c.json(problem, 403, {
          "Content-Type": "application/problem+json",
        });
      }
      if (result.error === "COVERAGE_UNVERIFIABLE") {
        return c.json(
          createProblemDetails({
            status: 409,
            title: "Coverage cannot be verified",
            detail: result.message,
            code: "COVERAGE_UNVERIFIABLE",
          }),
          409,
          { "Content-Type": "application/problem+json" },
        );
      }
      if (result.error === "COVERAGE_NOT_CONFIGURED") {
        return c.json(
          createProblemDetails({
            status: 409,
            title: "Coverage policy not configured",
            detail: result.message,
            code: "COVERAGE_NOT_CONFIGURED",
          }),
          409,
          { "Content-Type": "application/problem+json" },
        );
      }
      if (result.error === "TARGET_EMPLOYEE_NOT_FOUND") {
        return c.json(
          createProblemDetails({
            status: 404,
            title: "Not Found",
            detail: "Employee not found",
            code: "TARGET_EMPLOYEE_NOT_FOUND",
          }),
          404,
          { "Content-Type": "application/problem+json" },
        );
      }
      if (result.error === "LEAVE_TYPE_NOT_FOUND") {
        // Same answer as POST /leave/adjust for an unknown leave type.
        return c.json(
          createProblemDetails({
            status: 404,
            title: "Not Found",
            detail: "Leave type not found",
            code: "LEAVE_TYPE_NOT_FOUND",
          }),
          404,
          { "Content-Type": "application/problem+json" },
        );
      }
      if (result.error === "OVERLAPPING_REQUEST") {
        const problem = createProblemDetails({
          status: 409,
          title: "Conflict",
          detail: result.message,
          code: "OVERLAPPING_REQUEST",
        });
        return c.json(problem, 409, {
          "Content-Type": "application/problem+json",
        });
      }
      const problem = createProblemDetails({
        status: 400,
        title: "Validation Error",
        detail: "message" in result ? result.message : "Invalid leave request",
        code: result.error,
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }

    await deliverNotices(mailPort, result.outbound);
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
