// Shift swap routes: split from shifts.ts to keep files small.
import type { Hono } from "hono";
import type { ShiftRouteDeps } from "./shifts-deps.js";
import {
  createProblemDetails,
  CreateShiftSwapRequestSchema,
  DecideShiftSwapRequestSchema,
  ListShiftSwapsQuerySchema,
} from "@librehr/contracts";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../errors/index.js";
import { rosterWarnings } from "../lib/roster-warnings.js";
import {
  IdParamSchema,
  parseJsonBody,
  parseParams,
  parseQuery,
} from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { assertNotSelfApproval } from "../policies/approvals.js";
import { permissionScope, roleContext } from "../policies/can.js";
import {
  inEmployeeFilter,
  requireEmployeesInScope,
  resolvePolicyContext,
  scopedEmployeeFilter,
} from "../policies/context.js";
import { mayRoster, ROSTER_PERMISSION } from "./shifts-deps.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { logInspectorRead } from "../lib/inspector-access.js";
export function registerShiftSwapRoutes(router: Hono, deps: ShiftRouteDeps) {
  const { sql, shiftRepo, employeeRepo, auditRepo } = deps;
  // 8. GET /shifts/swaps - List shift swap requests
  router.get("/shifts/swaps", requireAuth, async (c) => {
    const user = c.get("user");
    const { status } = parseQuery(c, ListShiftSwapsQuerySchema);
    const swaps = await withUserTenant(sql, user, async (tx) => {
      // A swap is visible when either side is within the caller's scope.
      const filter = scopedEmployeeFilter(
        await resolvePolicyContext(c, tx),
        "time.record.read",
      );
      const filterObj: {
        status?: string | undefined;
        employeeId?: string | undefined;
      } = {};
      if (status) filterObj.status = status;
      if (filter.employeeId) filterObj.employeeId = filter.employeeId;

      const rows = await shiftRepo.getShiftSwaps(tx, filterObj);
      const visible = rows.filter(
        (s) =>
          inEmployeeFilter(filter, s.requesterId) ||
          inEmployeeFilter(filter, s.targetEmployeeId),
      );
      await logInspectorRead(auditRepo, tx, user, {
        action: "inspector.shift_swaps_access",
        resourceType: "shift_swap",
        metadata: { status: status ?? null, count: visible.length },
        subjectEmployeeIds: visible.flatMap((s) => [
          s.requesterId,
          s.targetEmployeeId,
        ]),
      });
      return visible;
    });
    return c.json(swaps);
  });

  // 9. POST /shifts/swaps - Request shift swap (employee)
  router.post("/shifts/swaps", requireAuth, async (c) => {
    const user = c.get("user");
    if (!permissionScope(roleContext(user), "time.clock")) {
      throw new ForbiddenError({
        detail: "You cannot request a shift swap",
      });
    }
    const data = await parseJsonBody(c, CreateShiftSwapRequestSchema);

    const swap = await withUserTenant(sql, user, async (tx) => {
      const currentEmp = await employeeRepo.findByUserId(tx, user.id);
      if (!currentEmp) {
        throw new ValidationError({
          detail: "User is not linked to an employee profile",
          code: "NO_EMPLOYEE_PROFILE",
        });
      }
      if (!(await employeeRepo.findById(tx, data.targetEmployeeId))) {
        throw new NotFoundError({ detail: "Employee not found" });
      }

      return shiftRepo.createShiftSwap(tx, {
        requesterId: currentEmp.id,
        targetEmployeeId: data.targetEmployeeId,
        requesterDate: data.requesterDate,
        targetDate: data.targetDate,
        reason: data.reason,
      });
    });

    return c.json(swap, 201);
  });

  // 10. PATCH /shifts/swaps/:id - Decide shift swap (manager or admin)
  router.patch("/shifts/swaps/:id", requireAuth, async (c) => {
    const user = c.get("user");
    if (!mayRoster(user)) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "Only managers and administrators can decide shift swaps",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const { id } = parseParams(c, IdParamSchema, {
      detail: "Shift swap request not found",
      code: "SWAP_NOT_FOUND",
    });
    const data = await parseJsonBody(c, DecideShiftSwapRequestSchema);

    const updated = await withUserTenant(sql, user, async (tx) => {
      const swap = await shiftRepo.findShiftSwapById(tx, id);
      if (!swap) return null;
      // Both rosters change, so both employees must be the decider's
      // reports (and a manager cannot decide their own swap).
      const ctx = await resolvePolicyContext(c, tx);
      // Nobody decides a swap of their own roster, admins included: both
      // the requester and the target are parties to it.
      for (const partyId of [swap.requesterId, swap.targetEmployeeId]) {
        const party = await employeeRepo.findById(tx, partyId);
        if (party) {
          assertNotSelfApproval(ctx, {
            employeeId: party.id,
            userId: party.userId,
          });
        }
      }
      await requireEmployeesInScope(
        ctx,
        ROSTER_PERMISSION,
        [swap.requesterId, swap.targetEmployeeId],
        (ids) => employeeRepo.findScopeByIds(tx, ids),
      );
      // Decided once: lock the row and re-read its status under the lock,
      // so a second approval cannot swap the roster back.
      if ((await shiftRepo.lockShiftSwapForDecision(tx, id)) !== "pending") {
        throw new ConflictError({
          code: "ALREADY_DECIDED",
          detail: "This request has already been decided",
        });
      }
      const decided = await shiftRepo.decideShiftSwap(tx, id, {
        status: data.status,
        approverId: ctx.employeeId ?? user.id,
      });
      // Ids only: the reason is free text and may be sensitive.
      await auditRepo.log(tx, {
        actorId: user.id,
        action: `shift.swap.${data.status}`,
        resourceType: "shift_swap",
        resourceId: id,
        metadata: {
          decision: data.status,
          requesterId: swap.requesterId,
          targetEmployeeId: swap.targetEmployeeId,
        },
      });
      if (!decided) return null;
      // TIM-005: an approval moves both rosters on both dates.
      const checked =
        data.status === "approved"
          ? await rosterWarnings(
              c,
              tx,
              [swap.requesterId, swap.targetEmployeeId].flatMap(
                (employeeId) => [
                  { employeeId, date: swap.requesterDate },
                  { employeeId, date: swap.targetDate },
                ],
              ),
            )
          : { warnings: [], warningCount: 0 };
      return { ...decided, ...checked };
    });

    if (!updated) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Shift swap request not found",
        code: "SWAP_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(updated);
  });
}
