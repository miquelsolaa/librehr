import { Hono, type Context } from "hono";
import type { Sql } from "postgres";
import {
  type EmployeeBadgeResponse,
  SetEmployeeBadgeSchema,
} from "@librehr/contracts";
import { AuditRepository, EmployeeRepository } from "@librehr/db";
import { requireAuth } from "../middleware/auth.js";
import {
  requireEmployeeInScope,
  resolvePolicyContext,
} from "../policies/context.js";
import { ConflictError } from "../errors/index.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { mapPgErrors, PG_UNIQUE_VIOLATION } from "../lib/pg-errors.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { queueWebhookEvent } from "../lib/webhook-outbox.js";
const employees = new EmployeeRepository();
const audit = new AuditRepository();

const badgeTaken = () =>
  new ConflictError({
    code: "BADGE_TAKEN",
    detail: "This badge is already assigned to another employee",
  });

/**
 * TIM-010: kiosk badges. A badge is an identifier the organization assigns,
 * so only callers with `employee.write` on the employee (HR/admin) may set or
 * clear it; employees cannot pick their own. Badges are unique per
 * organization. The audit entry never carries the badge value.
 */
export function createEmployeeBadgeRoutes(sql: Sql) {
  const router = new Hono();

  const writeBadge = async (
    c: Context,
    badgeId: string | null,
  ): Promise<EmployeeBadgeResponse> => {
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });
    const user = c.get("user");
    return mapPgErrors(
      () =>
        withUserTenant(sql, user, async (tx) => {
          await requireEmployeeInScope(
            await resolvePolicyContext(c, tx),
            "employee.write",
            async () => (await employees.findScopeByIds(tx, [id]))[0] ?? null,
          );
          // The unique index (migration 0050) is the last guard
          // against a concurrent assignment; this check gives the 409 first.
          if (badgeId && (await employees.isKioskBadgeTaken(tx, badgeId, id)))
            throw badgeTaken();
          await employees.setKioskBadge(tx, id, badgeId);
          await audit.log(tx, {
            actorId: user.id,
            action: "employee.kiosk_badge_updated",
            resourceType: "employee",
            resourceId: id,
            metadata: { cleared: badgeId === null },
          });
          // The badge value never leaves: receivers get the id only.
          await queueWebhookEvent(tx, "employee.updated", { employeeId: id });
          return { badgeId };
        }),
      { [PG_UNIQUE_VIOLATION]: badgeTaken },
    );
  };

  router.put("/people/:id/badge", requireAuth, async (c) => {
    const { badgeId } = await parseJsonBody(c, SetEmployeeBadgeSchema);
    return c.json(await writeBadge(c, badgeId));
  });

  router.delete("/people/:id/badge", requireAuth, async (c) =>
    c.json(await writeBadge(c, null)),
  );

  return router;
}
