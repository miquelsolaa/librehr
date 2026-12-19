import type { Hono } from "hono";
import type { Sql } from "postgres";
import { UpdateLocationRequestSchema } from "@librehr/contracts";
import { AuditRepository, LocationRepository } from "@librehr/db";
import { ForbiddenError, NotFoundError } from "../errors/index.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { withUserTenant } from "../lib/with-user-tenant.js";
import { requireAuth } from "../middleware/auth.js";
import { can, roleContext } from "../policies/can.js";

const FIELDS = ["name", "region", "city", "timezone"] as const;

/**
 * PATCH /org/locations/:id (ORG-002): corrects a work center's name, region,
 * city or time zone. The zone decides which business day a punch or leave
 * day falls on, so a wrong zone must be fixable, and the change is audited.
 */
export function registerUpdateLocationRoute(router: Hono, sql: Sql) {
  const locationRepo = new LocationRepository();
  const auditRepo = new AuditRepository();

  router.patch("/org/locations/:id", requireAuth, async (c) => {
    const user = c.get("user");
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Location not found",
    });
    if (!can(roleContext(user), "org.write")) {
      throw new ForbiddenError({
        detail: "You do not have permission to change locations",
      });
    }
    const input = await parseJsonBody(c, UpdateLocationRequestSchema, {
      code: "VALIDATION_FAILED",
      detail: "Invalid location details",
    });

    const updated = await withUserTenant(sql, user, async (tx) => {
      const before = await locationRepo.findById(tx, id);
      if (!before) return null;
      const after = await locationRepo.updateLocation(tx, id, input);
      if (!after) return null;
      const fields = FIELDS.filter((f) => before[f] !== after[f]);
      if (fields.length > 0) {
        // Field names and the zones only: names and cities stay out of the
        // audit trail, which external auditors read and nobody can erase.
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "location.update",
          resourceType: "location",
          resourceId: id,
          metadata: {
            fields,
            ...(fields.includes("timezone")
              ? { timezone: { from: before.timezone, to: after.timezone } }
              : {}),
          },
        });
      }
      return after;
    });
    if (!updated) throw new NotFoundError({ detail: "Location not found" });
    return c.json(updated);
  });
}
