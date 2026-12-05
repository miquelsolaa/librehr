import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import {
  RetentionRunViewSchema,
  RetentionSettingsPatchSchema,
  type AuthUser,
  type RetentionSettings,
} from "@librehr/contracts";
import {
  assertRetentionDays,
  RETENTION_CATEGORIES,
  RETENTION_CATEGORY_DEFINITIONS,
  RETENTION_MAX_DAYS,
} from "@librehr/core";
import {
  AuditRepository,
  RetentionRepository,
  withTenant,
  type TenantTx,
} from "@librehr/db";
import {
  ConflictError,
  ForbiddenError,
  ValidationError,
} from "../errors/index.js";
import { parseJsonBody } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { can, roleContext } from "../policies/can.js";

const retention = new RetentionRepository();
const audit = new AuditRepository();

function currentUser(c: Context): AuthUser {
  return (c.get as (key: string) => unknown)("user") as AuthUser;
}

const requireRetentionAdmin: MiddlewareHandler = async (c, next) => {
  if (
    !can(roleContext(currentUser(c)), "org.write") ||
    (c.get as (key: string) => unknown)("patId")
  ) {
    throw new ForbiddenError({ detail: "Administrator session required" });
  }
  await next();
};

async function readSettings(tx: TenantTx): Promise<RetentionSettings> {
  const policies = new Map(
    (await retention.listPolicies(tx)).map((row) => [row.category, row]),
  );
  const entry = await audit.latestByAction(tx, "retention.run");
  const parsed = RetentionRunViewSchema.safeParse(entry?.metadata);
  return {
    maxDays: RETENTION_MAX_DAYS,
    policies: RETENTION_CATEGORIES.map((category) => {
      const { defaultDays, legalMinimumDays } =
        RETENTION_CATEGORY_DEFINITIONS[category];
      const stored = policies.get(category);
      return {
        category,
        defaultDays,
        legalMinimumDays,
        retentionDays: stored?.retentionDays ?? defaultDays,
        enforcementEnabled: stored?.enforcementEnabled ?? false,
      };
    }),
    lastRun: parsed.success ? parsed.data : null,
  };
}

export function createRetentionSettingsRoutes(sql: Sql) {
  const router = new Hono();
  router.get(
    "/settings/retention",
    requireAuth,
    requireRetentionAdmin,
    async (c) => {
      const user = currentUser(c);
      return c.json(
        await withTenant(
          sql,
          { organizationId: user.organizationId, userId: user.id },
          readSettings,
        ),
      );
    },
  );

  router.patch(
    "/settings/retention",
    requireAuth,
    requireRetentionAdmin,
    async (c) => {
      const user = currentUser(c);
      const { periods } = await parseJsonBody(c, RetentionSettingsPatchSchema, {
        status: 422,
      });
      for (const { category, retentionDays } of periods) {
        try {
          assertRetentionDays(category, retentionDays);
        } catch {
          throw new ValidationError({
            status: 422,
            code: "INVALID_RETENTION_PERIOD",
            detail:
              "The period is outside the permitted range for this category",
          });
        }
      }

      const settings = await withTenant(
        sql,
        { organizationId: user.organizationId, userId: user.id },
        async (tx) => {
          const changes = [];
          // Stable row-lock order for requests that change overlapping categories.
          for (const { category, retentionDays } of [...periods].sort((a, b) =>
            a.category.localeCompare(b.category),
          )) {
            const updated = await retention.setReportingPeriod(tx, {
              category,
              retentionDays,
              actorId: user.id,
            });
            if (!updated) {
              throw new ConflictError({
                code: "RETENTION_POLICY_ENFORCED",
                detail:
                  "A period cannot be changed while enforcement is configured for it",
              });
            }
            if (updated.previousDays !== retentionDays) {
              changes.push({
                category,
                previousDays: updated.previousDays,
                retentionDays,
              });
            }
          }
          if (changes.length > 0) {
            await audit.log(tx, {
              actorId: user.id,
              action: "organization.retention_updated",
              resourceType: "organization",
              resourceId: user.organizationId,
              metadata: { changes },
            });
          }
          return readSettings(tx);
        },
      );
      return c.json(settings);
    },
  );

  return router;
}
