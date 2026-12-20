// Shift assignment and roster generation routes (TIM-004, TIM-005): split from shifts.ts.
import type { Hono } from "hono";
import type { ShiftRouteDeps } from "./shifts-deps.js";
import {
  createProblemDetails,
  AssignShiftsRequestSchema,
  GenerateRosterRequestSchema,
  ShiftAssignmentsQuerySchema,
  ROSTER_MAX_DAYS,
  rosterPeriodDays,
} from "@librehr/contracts";
import {
  addDays,
  generateRotationalRoster,
  type RotationalPattern,
  type ShiftDefinition,
} from "@librehr/core";
import { NotFoundError, ValidationError } from "../errors/index.js";
import { businessToday } from "../lib/business-date.js";
import { rosterWarnings } from "../lib/roster-warnings.js";
import { withNightMinutes } from "../lib/shift-night-minutes.js";
import { requireShiftTemplatesInTenant } from "../lib/tenant-refs.js";
import { parseJsonBody, parseQuery } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import {
  inEmployeeFilter,
  requireEmployeesInScope,
  resolvePolicyContext,
  scopedEmployeeFilter,
} from "../policies/context.js";
import { mayRoster, ROSTER_PERMISSION } from "./shifts-deps.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { logInspectorRead } from "../lib/inspector-access.js";
export function registerShiftRosterRoutes(router: Hono, deps: ShiftRouteDeps) {
  const { sql, shiftRepo, employeeRepo, auditRepo } = deps;
  // 5. GET /shifts/assignments - Get shift roster
  router.get("/shifts/assignments", requireAuth, async (c) => {
    const user = c.get("user");
    const query = parseQuery(c, ShiftAssignmentsQuerySchema);
    const { employeeId } = query;

    const assignments = await withUserTenant(sql, user, async (tx) => {
      const startDate = query.startDate ?? (await businessToday(c, tx));
      const endDate = query.endDate ?? addDays(startDate, 30);
      if (
        endDate < startDate ||
        rosterPeriodDays(startDate, endDate) > ROSTER_MAX_DAYS
      ) {
        throw new ValidationError({
          code: "INVALID_PERIOD",
          detail: `The period must end on or after its start and cover at most ${ROSTER_MAX_DAYS} days`,
        });
      }
      // Employees see their own roster, managers theirs and their reports'.
      const filter = scopedEmployeeFilter(
        await resolvePolicyContext(c, tx),
        "time.record.read",
        employeeId,
      );
      const rows = await shiftRepo.getShiftAssignments(tx, {
        startDate,
        endDate,
        employeeId: filter.employeeId,
      });
      const visible = rows.filter((r) =>
        inEmployeeFilter(filter, r.employeeId),
      );
      await logInspectorRead(auditRepo, tx, user, {
        action: "inspector.shift_roster_access",
        resourceType: "shift_assignment",
        metadata: {
          periodStart: startDate,
          periodEnd: endDate,
          employeeId: employeeId ?? null,
          count: visible.length,
        },
        subjectEmployeeIds: visible.map((r) => r.employeeId),
      });
      return withNightMinutes(visible);
    });
    return c.json(assignments);
  });

  // 6. POST /shifts/assignments - Assign shifts manually
  router.post("/shifts/assignments", requireAuth, async (c) => {
    const user = c.get("user");
    if (!mayRoster(user)) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "Only managers and administrators can assign shifts",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const data = await parseJsonBody(c, AssignShiftsRequestSchema);

    const checked = await withUserTenant(sql, user, async (tx) => {
      await requireEmployeesInScope(
        await resolvePolicyContext(c, tx),
        ROSTER_PERMISSION,
        data.assignments.map((a) => a.employeeId),
        (ids) => employeeRepo.findScopeByIds(tx, ids),
      );
      await requireShiftTemplatesInTenant(
        tx,
        data.assignments.flatMap((assignment) =>
          assignment.shiftTemplateId ? [assignment.shiftTemplateId] : [],
        ),
      );
      await shiftRepo.assignShifts(
        tx,
        data.assignments.map((a) => ({
          employeeId: a.employeeId,
          date: a.date,
          shiftTemplateId: a.shiftTemplateId ?? null,
          status: a.status ?? "scheduled",
          notes: a.notes ?? undefined,
        })),
      );
      // TIM-005: saved either way; the caller is told what breaks a limit.
      return rosterWarnings(c, tx, data.assignments);
    });
    return c.json({
      success: true,
      count: data.assignments.length,
      ...checked,
    });
  });

  // 7. POST /shifts/generate-roster - Generate continuous rotational cycle roster (TIM-004, TIM-005)
  router.post("/shifts/generate-roster", requireAuth, async (c) => {
    const user = c.get("user");
    if (!mayRoster(user)) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "Only managers and administrators can generate shift rosters",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const data = await parseJsonBody(c, GenerateRosterRequestSchema);

    const { patternId, anchorDate, startDate, endDate, employeeIds } = data;

    const result = await withUserTenant(sql, user, async (tx) => {
      await requireEmployeesInScope(
        await resolvePolicyContext(c, tx),
        ROSTER_PERMISSION,
        employeeIds,
        (ids) => employeeRepo.findScopeByIds(tx, ids),
      );

      // Fetch pattern and its steps
      const patterns = await shiftRepo.getShiftPatterns(tx);
      const patternRow = patterns.find((p) => p.id === patternId);
      if (!patternRow) {
        throw new NotFoundError({
          detail: "Shift pattern not found",
          code: "PATTERN_NOT_FOUND",
        });
      }

      const steps = await shiftRepo.getShiftPatternSteps(tx, patternId);
      const templates = await shiftRepo.getShiftTemplates(tx);

      const templateMap: Record<string, ShiftDefinition> = {};
      for (const t of templates) {
        templateMap[t.code] = {
          id: t.id,
          name: t.name,
          code: t.code,
          type: t.type as ShiftDefinition["type"],
          startTime: t.startTime,
          endTime: t.endTime,
          color: t.color,
          breakMinutes: t.breakMinutes,
        };
      }

      const pattern: RotationalPattern = {
        id: patternRow.id,
        name: patternRow.name,
        cycleDays: patternRow.cycleDays,
        steps: steps.map((s) => ({
          stepOrder: s.stepOrder,
          shiftCode: s.shiftCode ?? "OFF",
          isRest: s.isRest,
        })),
      };

      const generatedDays = generateRotationalRoster({
        pattern,
        anchorDate,
        startDate,
        endDate,
        shiftDefinitions: templateMap,
      });

      // Batch assignments for all targeted employees
      const assignmentsToSave: Array<{
        employeeId: string;
        date: string;
        shiftTemplateId: string | null;
        status: string;
      }> = [];

      for (const empId of employeeIds) {
        for (const item of generatedDays) {
          assignmentsToSave.push({
            employeeId: empId,
            date: item.date,
            shiftTemplateId: item.shift ? item.shift.id : null,
            status: "scheduled",
          });
        }
      }

      await shiftRepo.assignShifts(tx, assignmentsToSave);
      return {
        count: assignmentsToSave.length,
        daysGenerated: generatedDays.length,
        ...(await rosterWarnings(c, tx, assignmentsToSave)),
      };
    });

    return c.json(result, 201);
  });
}
