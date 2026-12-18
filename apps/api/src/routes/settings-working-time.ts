// TIM-005: organization working-time policy (rest, maximum hours, weekly
// averaging) behind the roster and timesheet warnings. Administrators only.
import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import {
  WorkingTimePolicyPatchSchema,
  type AuthUser,
  type WorkingTimePolicySettings,
} from "@librehr/contracts";
import {
  STATUTORY_WORKING_TIME_POLICY,
  type WorkingTimePolicy,
} from "@librehr/core";
import {
  AuditRepository,
  WorkingTimePolicyRepository,
  type TenantTx,
} from "@librehr/db";
import { ForbiddenError, ValidationError } from "../errors/index.js";
import { parseJsonBody } from "../lib/validate.js";
import { withUserTenant } from "../lib/with-user-tenant.js";
import { toWorkingTimePolicy } from "../lib/working-time-policy.js";
import { requireAuth } from "../middleware/auth.js";
import { can, roleContext } from "../policies/can.js";

const policies = new WorkingTimePolicyRepository();
const audit = new AuditRepository();

const FIELDS = [
  "minimumDailyRestHours",
  "maximumDailyHours",
  "maximumWeeklyHours",
  "weeklyHoursAveraging",
] as const satisfies readonly (keyof WorkingTimePolicy)[];

function currentUser(c: Context): AuthUser {
  return c.get("user");
}

const requireAdminSession: MiddlewareHandler = async (c, next) => {
  if (!can(roleContext(currentUser(c)), "org.write") || c.get("patId")) {
    throw new ForbiddenError({ detail: "Administrator session required" });
  }
  await next();
};

async function readSettings(tx: TenantTx): Promise<WorkingTimePolicySettings> {
  const row = await policies.get(tx);
  return {
    policy: row ? toWorkingTimePolicy(row) : STATUTORY_WORKING_TIME_POLICY,
    defaults: STATUTORY_WORKING_TIME_POLICY,
    configured: row !== null,
  };
}

export function createWorkingTimeSettingsRoutes(sql: Sql) {
  const router = new Hono();

  router.get(
    "/settings/working-time",
    requireAuth,
    requireAdminSession,
    async (c) =>
      c.json(await withUserTenant(sql, currentUser(c), readSettings)),
  );

  router.patch(
    "/settings/working-time",
    requireAuth,
    requireAdminSession,
    async (c) => {
      const user = currentUser(c);
      const patch = await parseJsonBody(c, WorkingTimePolicyPatchSchema, {
        status: 422,
      });
      const settings = await withUserTenant(sql, user, async (tx) => {
        const current = (await readSettings(tx)).policy;
        const next: WorkingTimePolicy = {
          minimumDailyRestHours:
            patch.minimumDailyRestHours ?? current.minimumDailyRestHours,
          maximumDailyHours:
            patch.maximumDailyHours ?? current.maximumDailyHours,
          maximumWeeklyHours:
            patch.maximumWeeklyHours ?? current.maximumWeeklyHours,
          weeklyHoursAveraging:
            patch.weeklyHoursAveraging ?? current.weeklyHoursAveraging,
        };
        if (next.maximumDailyHours > next.maximumWeeklyHours) {
          throw new ValidationError({
            status: 422,
            code: "INVALID_WORKING_TIME_POLICY",
            detail: "The daily maximum cannot exceed the weekly maximum",
          });
        }
        const previous = toWorkingTimePolicy(
          await policies.save(tx, {
            policy: next,
            defaults: STATUTORY_WORKING_TIME_POLICY,
            actorId: user.id,
          }),
        );
        // Figures only: the policy holds no personal data.
        const changes = FIELDS.filter((f) => previous[f] !== next[f]).map(
          (field) => ({ field, previous: previous[field], value: next[field] }),
        );
        if (changes.length > 0) {
          await audit.log(tx, {
            actorId: user.id,
            action: "organization.working_time_updated",
            resourceType: "organization",
            resourceId: user.organizationId,
            metadata: { changes },
          });
        }
        return readSettings(tx);
      });
      return c.json(settings);
    },
  );

  return router;
}
