import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  UpdateOrgSecuritySettingsSchema,
  createProblemDetails,
} from "@librehr/contracts";
import { OrganizationRepository, AuditRepository } from "@librehr/db";
import { requireAuth } from "../middleware/auth.js";
import { can } from "../policies/can.js";
import { readJsonBody } from "../lib/validate.js";
import { ConflictError } from "../errors/index.js";
import { loadTwoFactorState } from "../lib/two-factor-enforcement.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
export function createSettingsSecurityRoutes(sql: Sql) {
  const router = new Hono();
  const orgRepo = new OrganizationRepository();
  const auditRepo = new AuditRepository();

  // 1. GET /v1/settings/security - Get organization security settings
  router.get("/settings/security", requireAuth, async (c) => {
    const user = c.get("user");

    const org = await withUserTenant(sql, user, async (tx) => {
      return orgRepo.findById(tx, user.organizationId);
    });

    if (!org) {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "Organization not found",
          code: "ORG_NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }

    return c.json({
      requireTwoFactor: org.requireTwoFactor,
      auditorAccessMaxDays: org.auditorAccessMaxDays,
      secondaryLeadVisibility: org.secondaryLeadVisibility,
    });
  });

  // 2. PATCH /v1/settings/security - Update organization security settings (admin only)
  router.patch("/settings/security", requireAuth, async (c) => {
    const user = c.get("user");

    if (
      !can(
        {
          userId: user.id,
          role: user.role,
          organizationId: user.organizationId,
        },
        "org.write",
      )
    ) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Only organization admins can update security settings",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const parsed = UpdateOrgSecuritySettingsSchema.safeParse(
      await readJsonBody(c),
    );

    if (!parsed.success) {
      return c.json(
        createProblemDetails({
          status: 400,
          title: "Validation Error",
          detail: "Invalid security settings payload",
          code: "VALIDATION_ERROR",
        }),
        400,
        { "Content-Type": "application/problem+json" },
      );
    }

    // AUTH-003: requiring 2FA would immediately send an admin without it to
    // enrolment, so the admin who switches it on must have 2FA first.
    if (
      parsed.data.requireTwoFactor === true &&
      !(await loadTwoFactorState(sql, user)).twoFactorEnabled
    ) {
      throw new ConflictError({
        code: "TWO_FACTOR_REQUIRED_TO_ENFORCE",
        detail:
          "Set up two-factor authentication on your own account before requiring it for the organization",
      });
    }

    const stored = await withUserTenant(sql, user, async (tx) => {
      const updated = await orgRepo.updateSecuritySettings(
        tx,
        user.organizationId,
        {
          requireTwoFactor: parsed.data.requireTwoFactor,
          auditorAccessMaxDays: parsed.data.auditorAccessMaxDays,
          secondaryLeadVisibility: parsed.data.secondaryLeadVisibility,
        },
      );
      // Only the settings sent are logged (TIM-008: the auditor access
      // maximum is one of them).
      const metadata: Record<string, unknown> = {};
      if (parsed.data.requireTwoFactor !== undefined)
        metadata["requireTwoFactor"] = parsed.data.requireTwoFactor;
      if (parsed.data.auditorAccessMaxDays !== undefined)
        metadata["auditorAccessMaxDays"] = parsed.data.auditorAccessMaxDays;
      // ORG-007: who can see whom changed, so the new value is audited.
      if (parsed.data.secondaryLeadVisibility !== undefined)
        metadata["secondaryLeadVisibility"] =
          parsed.data.secondaryLeadVisibility;
      await auditRepo.log(tx, {
        actorId: user.id,
        action: "organization.security_updated",
        resourceType: "organizations",
        resourceId: user.organizationId,
        metadata,
      });
      return updated;
    });

    if (!stored) {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "Organization not found",
          code: "ORG_NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }

    return c.json(stored);
  });

  return router;
}
