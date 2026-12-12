import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  CreateLeaveTypeRequestSchema,
  CreateLeaveRequestSchema,
  DecideLeaveRequestSchema,
  hasDecisionReason,
  AdjustBalanceRequestSchema,
  CreateBlackoutPeriodSchema,
  CreateApprovalDelegationSchema,
  LeaveBalanceQuerySchema,
  ListLeaveRequestsQuerySchema,
  LEAVE_REQUESTS_MAX_PAGE_SIZE,
  ListBlackoutPeriodsQuerySchema,
  ListDelegationsQuerySchema,
} from "@librehr/contracts";
import {
  validateLeaveRequest,
  calculateWorkingDays,
  balancesByLeaveType,
  runningBalancesByLeaveType,
  availableForLeaveType,
  totalLedger,
} from "@librehr/core";
import {
  withTenant,
  LeaveRepository,
  HolidayRepository,
  EmployeeRepository,
  NotificationRepository,
  AuditRepository,
  DepartmentRepository,
} from "@librehr/db";
import { requireAuth } from "../middleware/auth.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../errors/index.js";
import { can, permissionScope, roleContext } from "../policies/can.js";
import {
  assertNotSelfApproval,
  canDecideLeave,
  approvesForOthers,
  canSelfApproveLeave,
  isOwnRequest,
  loadDelegatedManagerIds,
} from "../policies/approvals.js";
import { requireEmployeeInTenant } from "../lib/tenant-refs.js";
import { toLeaveRequestResponse } from "../lib/approval-items.js";
import { canOnEmployee, resolvePolicyContext } from "../policies/context.js";
import { businessToday } from "../lib/business-date.js";
import { deliverNotices } from "../lib/notice-mail.js";
import {
  notifyLeaveApprovers,
  notifyLeaveDecision,
} from "../lib/leave-notice-dispatch.js";
import {
  IdParamSchema,
  parseJsonBody,
  parseParams,
  parseQuery,
} from "../lib/validate.js";
import {
  canManageBlackout,
  mayManageBlackouts,
} from "../policies/leave-blackouts.js";
import { checkLeaveCoverage } from "../lib/leave-coverage.js";
import type { MailPort } from "../ports/mail.js";

const blackoutForbidden = () =>
  new ForbiddenError({
    detail: "You cannot manage blackout periods for this scope",
  });

/** Longest leave request, in calendar years between its first and last day. */
const MAX_REQUEST_SPAN_YEARS = 10;

export function createLeaveRoutes(
  sql: Sql,
  mailPort?: MailPort,
  options: { appUrl?: string | undefined } = {},
) {
  const router = new Hono();
  const leaveRepo = new LeaveRepository();
  const holidayRepo = new HolidayRepository();
  const employeeRepo = new EmployeeRepository();
  const notificationRepo = new NotificationRepository();
  const auditRepo = new AuditRepository();
  const departmentRepo = new DepartmentRepository();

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
      async (tx) => {
        let employeeId = reqData.employeeId;
        const currentEmp = await employeeRepo.findByUserId(tx, user.id);

        if (!employeeId) {
          if (!currentEmp) {
            return { error: "NO_EMPLOYEE_PROFILE" as const };
          }
          employeeId = currentEmp.id;
        } else if (!currentEmp || currentEmp.id !== employeeId) {
          // Submitting on behalf of another employee requires HR admin permission (LEA-010)
          const allowed = can(
            {
              userId: user.id,
              organizationId: user.organizationId,
              role: user.role,
            },
            "employee.write",
          );
          if (!allowed) {
            return { error: "FORBIDDEN" as const };
          }
        }

        const targetEmp = await employeeRepo.findById(tx, employeeId);
        if (!targetEmp) {
          return { error: "TARGET_EMPLOYEE_NOT_FOUND" as const };
        }

        // One submission per employee at a time: everything read below
        // (requests, ledger) stays true until this request is inserted.
        await leaveRepo.lockEmployeeRequests(tx, employeeId);

        // The leave type must belong to this tenant: its ledger entries
        // reference it (LEA-005, same-tenant foreign key since 0033).
        if (!(await leaveRepo.findLeaveTypeById(tx, reqData.leaveTypeId))) {
          return {
            error: "LEAVE_TYPE_NOT_FOUND" as const,
            message: "Unknown leave type",
          };
        }

        // Holidays of every year the request touches (LEA-003): a December
        // to January request must not count 1 and 6 January as working days.
        const startYear = Number(reqData.startDate.slice(0, 4));
        const endYear = Number(reqData.endDate.slice(0, 4));
        // One calendar read per year, so an absurd span is refused up front.
        if (endYear - startYear > MAX_REQUEST_SPAN_YEARS) {
          return {
            error: "INVALID_DATES" as const,
            message: "Invalid date range",
          };
        }
        const holidaysSet = new Set<string>();
        if (targetEmp.locationId) {
          // Read only (LEA-003): a location with no calendar has no holidays.
          for (let year = startYear; year <= endYear; year++) {
            const holidays = await holidayRepo.getHolidaysForLocation(
              tx,
              targetEmp.locationId,
              year,
            );
            for (const h of holidays) holidaysSet.add(h.date);
          }
        }

        // Calculate working days
        let workingDaysCalc;
        try {
          workingDaysCalc = calculateWorkingDays({
            startDate: reqData.startDate,
            endDate: reqData.endDate,
            halfDayStart: reqData.halfDayStart,
            halfDayEnd: reqData.halfDayEnd,
            holidays: holidaysSet,
          });
        } catch {
          // Inverted or impossible dates (e.g. 2027-02-30). The thrown text
          // echoes input and internals, so the client gets a fixed detail.
          return {
            error: "INVALID_DATES" as const,
            message: "Invalid date range",
          };
        }

        if (workingDaysCalc.totalWorkingDays <= 0) {
          return {
            error: "ZERO_DAYS" as const,
            message: "The requested period contains 0 working days",
          };
        }

        // Blackouts and coverage across primary and secondary departments
        // (LEA-007, ORG-007).
        const coverageFailure = await checkLeaveCoverage(tx, {
          employeeId,
          primaryDepartmentId: targetEmp.departmentId,
          startDate: reqData.startDate,
          endDate: reqData.endDate,
          halfDayStart: reqData.halfDayStart,
          halfDayEnd: reqData.halfDayEnd,
          workingDays: workingDaysCalc.breakdown.workingDays,
        });
        if (coverageFailure) return coverageFailure;

        // Validate request against existing requests and ledger
        const ledgerRows = await leaveRepo.getLedgerEntries(tx, employeeId);
        // LEA-005 / LEA-004: only leave types the employee has a policy for
        // are balance-limited. Such a request draws on its own type's
        // balance plus any legacy unassigned balance not spent by other
        // limited types. Sick leave and statutory permits never are.
        const limitedTypeIds = await leaveRepo.listPolicyLeaveTypeIds(
          tx,
          employeeId,
        );
        const enforceBalance = limitedTypeIds.has(reqData.leaveTypeId);
        const existingReqs = await leaveRepo.getLeaveRequests(tx, {
          employeeId,
        });

        const validation = validateLeaveRequest({
          proposal: {
            startDate: reqData.startDate,
            endDate: reqData.endDate,
            halfDayStart: reqData.halfDayStart,
            halfDayEnd: reqData.halfDayEnd,
          },
          ledgerEntries: ledgerRows.map((r) => ({
            id: r.id,
            employeeId: r.employeeId,
            entryType: r.entryType as
              | "accrual"
              | "usage"
              | "adjustment"
              | "carryover"
              | "forfeit"
              | "expiry"
              | "reversal",
            amount: r.amount,
            unit: (r.unit as "days" | "hours") ?? "days",
            effectiveDate: r.effectiveDate,
            createdAt: r.createdAt.toISOString(),
          })),
          existingRequests: existingReqs.map((r) => ({
            id: r.id,
            startDate: r.startDate,
            endDate: r.endDate,
            status: r.status as
              "pending" | "approved" | "rejected" | "cancelled",
          })),
          holidays: holidaysSet,
          availableBalance: availableForLeaveType(
            ledgerRows,
            reqData.leaveTypeId,
            limitedTypeIds,
          ),
          allowNegativeBalance: !enforceBalance,
        });

        if (!validation.valid) {
          return {
            error: validation.reason,
            message: validation.message,
          };
        }

        // Insert leave request
        const newReq = await leaveRepo.createLeaveRequest(tx, {
          employeeId,
          leaveTypeId: reqData.leaveTypeId,
          startDate: reqData.startDate,
          endDate: reqData.endDate,
          halfDayStart: reqData.halfDayStart,
          halfDayEnd: reqData.halfDayEnd,
          workingDays: workingDaysCalc.totalWorkingDays,
          notes: reqData.notes ?? null,
        });

        // Audit log
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "leave.request.create",
          resourceType: "leave_request",
          resourceId: newReq.id,
          metadata: {
            employeeId,
            startDate: reqData.startDate,
            endDate: reqData.endDate,
            workingDays: workingDaysCalc.totalWorkingDays,
          },
        });

        // In-app notification to manager (if designated)
        if (targetEmp.managerId) {
          const managerEmp = await employeeRepo.findById(
            tx,
            targetEmp.managerId,
          );
          if (managerEmp?.userId) {
            await notificationRepo.create(tx, {
              userId: managerEmp.userId,
              title: "New Leave Request",
              body: `${targetEmp.firstName} ${targetEmp.lastName} requested ${workingDaysCalc.totalWorkingDays} day(s) off (${reqData.startDate} to ${reqData.endDate}).`,
              category: "leave_request",
              link: "/approvals",
            });
          }
        }

        // NOT-001: approvers hear about the request by email after commit.
        const outbound = await notifyLeaveApprovers(tx, {
          employee: targetEmp,
          employeeName: `${targetEmp.firstName} ${targetEmp.lastName}`,
          startDate: reqData.startDate,
          endDate: reqData.endDate,
          today: await businessToday(c, tx),
          appUrl: options.appUrl,
        });
        return { request: newReq, employee: targetEmp, outbound };
      },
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

  // 6. POST /leave/requests/:id/decide - Approve or Reject request
  router.post("/leave/requests/:id/decide", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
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

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const req = await leaveRepo.getLeaveRequestById(tx, requestId);
        if (!req) return { error: "NOT_FOUND" as const };

        const targetEmp = await employeeRepo.findById(tx, req.employeeId);
        if (!targetEmp) return { error: "NOT_FOUND" as const };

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
          return { error: "FORBIDDEN" as const };
        }

        // Decided once: lock the row and re-read its status under the lock.
        if ((await leaveRepo.lockForDecision(tx, requestId)) !== "pending") {
          throw new ConflictError({
            code: "ALREADY_DECIDED",
            detail: "This request has already been decided",
          });
        }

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
                metadata: { decision: "approve", employeeId: targetEmp.id },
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
                },
              },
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

        // NOT-001: the requester hears the decision by email after commit.
        const outbound = await notifyLeaveDecision(tx, {
          employee: targetEmp,
          decision: parsed.data.decision,
          startDate: req.startDate,
          endDate: req.endDate,
          appUrl: options.appUrl,
        });
        return { request: updated, outbound };
      },
    );

    if ("error" in result) {
      if (result.error === "NOT_FOUND") {
        const problem = createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "Leave request not found",
          code: "REQUEST_NOT_FOUND",
        });
        return c.json(problem, 404, {
          "Content-Type": "application/problem+json",
        });
      }
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to approve/reject this request",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    await deliverNotices(mailPort, result.outbound);
    const { request: updated } = result;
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

  // 7. POST /leave/requests/:id/cancel - Cancel request (appends compensating reversal if approved)
  router.post("/leave/requests/:id/cancel", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id: requestId } = parseParams(c, IdParamSchema, {
      detail: "Leave request not found",
      code: "REQUEST_NOT_FOUND",
    });

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const req = await leaveRepo.getLeaveRequestById(tx, requestId);
        if (!req) return { error: "NOT_FOUND" as const };

        const currentEmp = await employeeRepo.findByUserId(tx, user.id);
        const isSelf = currentEmp && currentEmp.id === req.employeeId;
        // Cancelling someone else's request is an organization-wide
        // approver action, never a reports-scoped one.
        const approvesAll = can(roleContext(user), "leave.request.approve");

        if (!isSelf && !approvesAll) {
          return { error: "FORBIDDEN" as const };
        }

        // A reversal takes effect today in the employee's location zone.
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
        const outcome = await leaveRepo.cancelLeaveRequest(
          tx,
          requestId,
          today,
        );
        if (!outcome.ok) {
          if (outcome.reason === "NOT_FOUND") {
            return { error: "NOT_FOUND" as const };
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

        return { request: cancelled };
      },
    );

    if ("error" in result) {
      if (result.error === "NOT_FOUND") {
        const problem = createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "Leave request not found",
          code: "REQUEST_NOT_FOUND",
        });
        return c.json(problem, 404, {
          "Content-Type": "application/problem+json",
        });
      }
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to cancel this request",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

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

  // 8. POST /leave/adjust - Direct HR balance adjustment (LEA-010)
  router.post("/leave/adjust", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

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

    const entry = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const emp = await employeeRepo.findById(tx, parsed.data.employeeId);
        if (!emp) return "EMPLOYEE_NOT_FOUND" as const;
        const { leaveTypeId } = parsed.data;
        if (
          leaveTypeId !== null &&
          !(await leaveRepo.findLeaveTypeById(tx, leaveTypeId))
        ) {
          return "LEAVE_TYPE_NOT_FOUND" as const;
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
      },
    );

    if (typeof entry === "string") {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail:
          entry === "EMPLOYEE_NOT_FOUND"
            ? "Employee not found"
            : "Leave type not found",
        code: entry,
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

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

  // 10. GET /leave/blackouts - List blackout periods (LEA-007)
  router.get("/leave/blackouts", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { departmentId: deptId } = parseQuery(
      c,
      ListBlackoutPeriodsQuerySchema,
    );

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return leaveRepo.listBlackoutPeriods(tx, deptId);
      },
    );

    return c.json(
      result.map((b) => ({
        ...b,
        createdAt: b.createdAt.toISOString(),
      })),
    );
  });

  // 11. POST /leave/blackouts - Create a blackout period (LEA-007)
  router.post("/leave/blackouts", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const data = await parseJsonBody(c, CreateBlackoutPeriodSchema);
    if (!mayManageBlackouts(user)) throw blackoutForbidden();

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const department = data.departmentId
          ? await departmentRepo.findById(tx, data.departmentId)
          : null;
        // A foreign id finds nothing under RLS: same 404 as an unknown one.
        if (data.departmentId && !department)
          throw new NotFoundError({
            code: "DEPARTMENT_NOT_FOUND",
            detail: "Department not found",
          });
        const ctx = await resolvePolicyContext(c, tx);
        if (!canManageBlackout(ctx, department)) throw blackoutForbidden();

        const item = await leaveRepo.createBlackoutPeriod(tx, data);
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "leave.blackout.create",
          resourceType: "blackout_period",
          resourceId: item.id,
          metadata: {
            departmentId: item.departmentId,
            // Ids and dates only: the free-text reason stays on the blackout.
            startDate: data.startDate,
            endDate: data.endDate,
          },
        });
        return item;
      },
    );

    return c.json(
      {
        ...created,
        createdAt: created.createdAt.toISOString(),
      },
      201,
    );
  });

  // 11b. DELETE /leave/blackouts/:id - Remove a blackout period (LEA-007)
  router.delete("/leave/blackouts/:id", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id } = parseParams(c, IdParamSchema, {
      code: "BLACKOUT_NOT_FOUND",
      detail: "Blackout period not found",
    });
    if (!mayManageBlackouts(user)) throw blackoutForbidden();

    await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const blackout = await leaveRepo.findBlackoutPeriodById(tx, id);
        if (!blackout)
          throw new NotFoundError({
            code: "BLACKOUT_NOT_FOUND",
            detail: "Blackout period not found",
          });
        // A blackout whose department was deleted still covers nobody it
        // can be scoped to, so only org.write may remove it.
        const department = blackout.departmentId
          ? await departmentRepo.findById(tx, blackout.departmentId)
          : null;
        const ctx = await resolvePolicyContext(c, tx);
        const allowed =
          blackout.departmentId && !department
            ? canManageBlackout(ctx, null)
            : canManageBlackout(ctx, department);
        if (!allowed) throw blackoutForbidden();

        await leaveRepo.deleteBlackoutPeriod(tx, id);
        // Ids and dates only: the free-text reason stays out of the log.
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "leave.blackout.delete",
          resourceType: "blackout_period",
          resourceId: id,
          metadata: {
            departmentId: blackout.departmentId,
            startDate: blackout.startDate,
            endDate: blackout.endDate,
          },
        });
      },
    );

    return c.json({ success: true });
  });

  // 12. GET /leave/delegations - List approval delegations (LEA-008)
  router.get("/leave/delegations", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    // A malformed id must not reach the uuid cast (500).
    const { employeeId: empId } = parseQuery(c, ListDelegationsQuerySchema);

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // Admins see the organization's delegations (optionally filtered);
        // everyone else only those they take part in. A user without a
        // linked employee takes part in none, so the list is empty rather
        // than unfiltered (delegation reasons may be sensitive).
        const ctx = await resolvePolicyContext(c, tx);
        if (can(ctx, "leave.request.read")) {
          return leaveRepo.listApprovalDelegations(tx, {
            kind: "organization",
            employeeId: empId,
          });
        }
        const { employeeId } = ctx;
        if (!employeeId) return [];
        return leaveRepo.listApprovalDelegations(tx, {
          kind: "participant",
          employeeId,
        });
      },
    );

    return c.json(
      result.map((d) => ({
        ...d,
        createdAt: d.createdAt.toISOString(),
      })),
    );
  });

  // 13. POST /leave/delegations - Create approval delegation (LEA-008)
  router.post("/leave/delegations", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const body = await c.req.json().catch(() => null);
    const parsed = CreateApprovalDelegationSchema.safeParse(body);

    if (!parsed.success) {
      const problem = createProblemDetails({
        status: 400,
        title: "Validation Error",
        detail: parsed.error.issues.map((e) => e.message).join(", "),
        code: "VALIDATION_ERROR",
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // A delegation hands over approve power, so only a role that
        // approves for others may create one; otherwise the delegate would
        // gain a power the delegator never had.
        const ctx = await resolvePolicyContext(c, tx);
        if (!approvesForOthers(ctx.role)) {
          throw new ForbiddenError({
            detail: "Only approvers can delegate leave approvals",
          });
        }
        const currentEmp = await employeeRepo.findByUserId(tx, user.id);
        if (!currentEmp) return null;
        if (parsed.data.delegateEmployeeId === currentEmp.id) {
          throw new ValidationError({
            status: 422,
            code: "SELF_DELEGATION",
            detail: "You cannot delegate approvals to yourself",
            issues: [
              { field: "delegateEmployeeId", message: "Must be someone else" },
            ],
          });
        }
        // Same 404 for another tenant's employee as for an unknown id.
        await requireEmployeeInTenant(tx, parsed.data.delegateEmployeeId, {
          code: "DELEGATE_NOT_FOUND",
          detail: "Delegate not found",
        });

        const delegation = await leaveRepo.createApprovalDelegation(tx, {
          managerEmployeeId: currentEmp.id,
          delegateEmployeeId: parsed.data.delegateEmployeeId,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
          reason: parsed.data.reason,
        });

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "leave.delegation.create",
          resourceType: "approval_delegation",
          resourceId: delegation.id,
          metadata: {
            managerEmployeeId: currentEmp.id,
            delegateEmployeeId: parsed.data.delegateEmployeeId,
            startDate: parsed.data.startDate,
            endDate: parsed.data.endDate,
          },
        });

        return delegation;
      },
    );

    if (!created) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Current employee profile not found",
        code: "EMPLOYEE_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(
      {
        ...created,
        createdAt: created.createdAt.toISOString(),
      },
      201,
    );
  });

  return router;
}
