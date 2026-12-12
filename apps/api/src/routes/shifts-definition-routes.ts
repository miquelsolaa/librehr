// Shift template and rotational pattern routes: split from shifts.ts to keep files small.
import type { Hono } from "hono";
import type { ShiftRouteDeps } from "./shifts-deps.js";
import {
  type AuthUser,
  createProblemDetails,
  CreateShiftTemplateRequestSchema,
  CreateShiftPatternRequestSchema,
} from "@librehr/contracts";
import { withTenant } from "@librehr/db";
import { requireShiftTemplatesInTenant } from "../lib/tenant-refs.js";
import { parseJsonBody } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { can, roleContext } from "../policies/can.js";
import { requireShiftDefinitionAccess } from "./shifts-deps.js";

export function registerShiftDefinitionRoutes(
  router: Hono,
  deps: ShiftRouteDeps,
) {
  const { sql, shiftRepo } = deps;
  // 1. GET /shifts/templates - List shift templates
  router.get("/shifts/templates", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    requireShiftDefinitionAccess(user);
    const templates = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => shiftRepo.getShiftTemplates(tx),
    );
    return c.json(templates);
  });

  // 2. POST /shifts/templates - Create shift template (admin only)
  router.post("/shifts/templates", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    if (!can(roleContext(user), "org.write")) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "Only administrators can create shift templates",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const data = await parseJsonBody(c, CreateShiftTemplateRequestSchema);

    const template = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => shiftRepo.createShiftTemplate(tx, data),
    );
    return c.json(template, 201);
  });

  // 3. GET /shifts/patterns - List rotational patterns with steps
  router.get("/shifts/patterns", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    requireShiftDefinitionAccess(user);
    const patterns = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const list = await shiftRepo.getShiftPatterns(tx);
        const steps = await shiftRepo.listShiftPatternSteps(tx);
        return list.map((p) => ({
          ...p,
          steps: steps.filter((s) => s.patternId === p.id),
        }));
      },
    );
    return c.json(patterns);
  });

  // 4. POST /shifts/patterns - Create rotational pattern (admin only)
  router.post("/shifts/patterns", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    if (!can(roleContext(user), "org.write")) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "Only administrators can create shift patterns",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const data = await parseJsonBody(c, CreateShiftPatternRequestSchema);

    const pattern = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        await requireShiftTemplatesInTenant(
          tx,
          data.steps.flatMap((s) =>
            s.shiftTemplateId ? [s.shiftTemplateId] : [],
          ),
        );
        return shiftRepo.createShiftPattern(tx, {
          name: data.name,
          cycleDays: data.cycleDays,
          description: data.description,
          steps: data.steps.map((s) => ({
            stepOrder: s.stepOrder,
            shiftTemplateId: s.shiftTemplateId ?? null,
            isRest: s.isRest,
          })),
        });
      },
    );
    return c.json(pattern, 201);
  });
}
