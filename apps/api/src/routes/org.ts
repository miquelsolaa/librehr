import { Hono } from "hono";
import type { Sql } from "postgres";
import type { AuthUser } from "@librehr/contracts";
import {
  createProblemDetails,
  UpdateOrganizationSchema,
  WorkingWeekSchema,
} from "@librehr/contracts";
import { AuditRepository, withTenant } from "@librehr/db";
import { ForbiddenError, NotFoundError } from "../errors/index.js";
import { parseJsonBody } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { can, roleContext } from "../policies/can.js";

export function createOrgRoutes(sql: Sql) {
  const router = new Hono();

  router.get("/org", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const orgs = await sql<
      {
        id: string;
        name: string;
        slug: string;
        default_locale: "ca" | "es" | "en";
        timezone: string;
        working_week: unknown;
        created_at: Date;
        updated_at: Date;
      }[]
    >`
      SELECT id, name, slug, default_locale, timezone, working_week, created_at, updated_at
      FROM organizations
      WHERE id = ${user.organizationId}
      LIMIT 1
    `;

    const org = orgs[0];
    if (!org) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Organization not found",
        code: "ORG_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json(toOrganizationResponse(org));
  });

  // ADM-003: organization settings edit (name, default locale, time zone).
  // Administrator sessions only: org.write is admin-only, and personal access
  // tokens are refused as reports are, so a token never changes org settings.
  router.patch("/org", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    if (
      !can(roleContext(user), "org.write") ||
      (c.get as (key: string) => unknown)("patId")
    )
      throw new ForbiddenError({
        detail: "Administrator session required",
      });

    const body = await parseJsonBody(c, UpdateOrganizationSchema);
    const changed = Object.keys(body).filter(
      (key) => body[key as keyof typeof body] !== undefined,
    );

    const org = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // ORG-001: the working week is a template only. Writing it never
        // touches schedules, time or leave calculations.
        const rows = await tx<OrgRow[]>`
          UPDATE organizations
          SET name = COALESCE(${body.name ?? null}::text, name),
              default_locale = COALESCE(${body.defaultLocale ?? null}::text, default_locale),
              timezone = COALESCE(${body.timezone ?? null}::text, timezone),
              working_week = COALESCE(${body.workingWeek ? tx.json(body.workingWeek) : null}::jsonb, working_week),
              updated_at = now()
          WHERE id = ${user.organizationId}
          RETURNING id, name, slug, default_locale, timezone, working_week, created_at, updated_at`;
        const row = rows[0];
        if (!row) throw new NotFoundError({ detail: "Organization not found" });
        if (changed.length > 0) {
          await new AuditRepository().log(tx, {
            actorId: user.id,
            action: "org.update",
            resourceType: "organization",
            resourceId: user.organizationId,
            metadata: { fields: changed },
          });
        }
        return row;
      },
    );

    return c.json(toOrganizationResponse(org));
  });

  return router;
}

interface OrgRow {
  id: string;
  name: string;
  slug: string;
  default_locale: "ca" | "es" | "en";
  timezone: string;
  working_week: unknown;
  created_at: Date;
  updated_at: Date;
}

function toOrganizationResponse(org: OrgRow) {
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    defaultLocale: org.default_locale,
    timezone: org.timezone,
    workingWeek: WorkingWeekSchema.nullable().parse(org.working_week),
    createdAt: new Date(org.created_at).toISOString(),
    updatedAt: new Date(org.updated_at).toISOString(),
  };
}
