import { Hono } from "hono";
import type { Sql } from "postgres";
import { ROLE_PERMISSIONS, createProblemDetails } from "@librehr/contracts";
import { requireAuth } from "../middleware/auth.js";
import { enrolmentRequired } from "../lib/two-factor-enforcement.js";

export function createMeRoutes(sql: Sql) {
  const router = new Hono();

  router.get("/me", requireAuth, async (c) => {
    const user = c.get("user");

    // Load active organization details
    const orgs = await sql<
      {
        id: string;
        name: string;
        slug: string;
        default_locale: string;
        timezone: string;
        require_two_factor: boolean;
      }[]
    >`
      SELECT id, name, slug, default_locale, timezone, COALESCE(require_two_factor, false) as require_two_factor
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

    // users is a global table without RLS (AUTH-001 email verification).
    const [account] = await sql<
      { emailVerified: boolean; twoFactorEnabled: boolean }[]
    >`
      SELECT email_verified AS "emailVerified",
             two_factor_enabled AS "twoFactorEnabled"
      FROM users WHERE id = ${user.id}
    `;

    const permissions = (ROLE_PERMISSIONS[user.role] ?? []).map(
      (p) => p.permission,
    );

    return c.json({
      user,
      organization: {
        id: org.id,
        name: org.name,
        slug: org.slug,
        defaultLocale: org.default_locale,
        timezone: org.timezone,
        requireTwoFactor: org.require_two_factor,
      },
      permissions,
      emailVerified: account?.emailVerified ?? false,
      // AUTH-003: the organization requires 2FA and this account has none,
      // so every other route answers TWO_FACTOR_ENROLMENT_REQUIRED.
      twoFactorEnrolmentRequired: enrolmentRequired({
        role: user.role,
        requireTwoFactor: org.require_two_factor,
        twoFactorEnabled: account?.twoFactorEnabled ?? false,
      }),
    });
  });

  return router;
}
