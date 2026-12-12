// Create and resend invitation endpoints (AUTH-005), split from invitations.ts.
import {
  type AuthUser,
  createProblemDetails,
  CreateInvitationRequestSchema,
  INVITATION_NOT_PENDING_CODE,
} from "@librehr/contracts";
import { withTenant } from "@librehr/db";
import { AppError, ConflictError, NotFoundError } from "../errors/index.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { requireInteractiveSession } from "../middleware/pat-scopes.js";
import { can } from "../policies/can.js";
import { invitationEmail } from "../lib/invitation-email.js";
import { logger } from "../middleware/logger.js";
import { resolveAuditorAccessEnd } from "../lib/auditor-access.js";
import { requireDepartmentInTenant } from "../lib/primary-department.js";
import type { Hono } from "hono";
import type { InvitationRoutesContext } from "./invitations-context.js";

/** Roles whose invitation grants access control: interactive sessions only. */
const INTERACTIVE_ONLY_INVITE_ROLES: ReadonlySet<string> = new Set([
  "admin",
  "auditor",
  // TIM-010: a kiosk invitation hands a device a session of the organization.
  "kiosk",
]);

export function registerInvitationSendRoutes(
  router: Hono,
  ctx: InvitationRoutesContext,
): void {
  const {
    sql,
    mailPort,
    appUrl,
    limit,
    invitationRepo,
    auditRepo,
    auditorRepo,
  } = ctx;
  router.post("/invitations", requireAuth, limit.create, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "employee.write",
    );

    if (!allowed) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to invite employees",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const input = await parseJsonBody(c, CreateInvitationRequestSchema, {
      code: "VALIDATION_FAILED",
    });

    // Inviting an admin or an auditor grants access, like the /v1/auditors
    // routes (TIM-008), so it needs an interactive session: never a personal
    // access token, even an admin one (issue #35). Manager and employee
    // invitations still accept admin-scoped tokens.
    if (INTERACTIVE_ONLY_INVITE_ROLES.has(input.role)) {
      requireInteractiveSession(c);
    }

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // TIM-008: the schema guarantees a last day of access for auditors
        // (and none for other roles); it must also fit the organization's
        // window, and becomes the instant access ends in its time zone.
        const accessExpiresAt =
          input.accessUntil === undefined
            ? null
            : resolveAuditorAccessEnd(
                input.accessUntil,
                await auditorRepo.window(tx),
              );

        // ORG-007 (ADR 0008 decision 13): the invited employee's primary
        // department, checked against this tenant (schema: auditors none).
        if (input.departmentId !== undefined)
          await requireDepartmentInTenant(tx, input.departmentId);

        const invite = await invitationRepo.create(tx, {
          email: input.email,
          role: input.role,
          invitedById: user.id,
          accessExpiresAt,
          departmentId: input.departmentId ?? null,
        });

        // No PII in audit metadata: the invitation id identifies the invitee.
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "invitation.create",
          resourceType: "invitation",
          resourceId: invite.id,
          metadata: {
            role: input.role,
            accessExpiresAt: accessExpiresAt?.toISOString() ?? null,
          },
        });

        return invite;
      },
    );

    // A relative link cannot be opened from a mail client, so without
    // APP_URL no email is sent; the invitation can still be shared by hand.
    if (mailPort && appUrl) {
      const [org] = await sql<{ name: string; defaultLocale: string }[]>`
        SELECT name, default_locale AS "defaultLocale"
        FROM organizations WHERE id = ${user.organizationId}`;
      const message = invitationEmail(
        appUrl,
        org?.defaultLocale,
        org?.name,
        created.token,
      );
      await mailPort
        .sendMail({ to: created.email, ...message })
        .catch((err: unknown) => {
          // Invitation creation must not fail on delivery. Only the error
          // class: SMTP messages often quote the recipient address.
          logger.error(
            { errName: err instanceof Error ? err.name : "unknown" },
            "invitation email failed",
          );
        });
    }

    return c.json(
      {
        id: created.id,
        email: created.email,
        role: created.role,
        expiresAt: new Date(created.expiresAt).toISOString(),
        accessExpiresAt: created.accessExpiresAt
          ? new Date(created.accessExpiresAt).toISOString()
          : null,
        acceptedAt: created.acceptedAt
          ? new Date(created.acceptedAt).toISOString()
          : null,
        createdAt: new Date(created.createdAt).toISOString(),
      },
      201,
    );
  });

  // AUTH-005: a pending invitation gets a new link, so the old one stops
  // working at once, and a fresh 7-day expiry. The email goes out again with
  // the existing invitation template. Auditor and admin invitations grant
  // access, so like their creation they need an interactive session.
  router.post(
    "/invitations/:id/resend",
    requireAuth,
    limit.resendUser,
    limit.resend,
    async (c) => {
      const user = (c.get as (key: string) => unknown)("user") as AuthUser;

      const allowed = can(
        {
          userId: user.id,
          organizationId: user.organizationId,
          role: user.role,
        },
        "employee.write",
      );
      if (!allowed) {
        const problem = createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "You do not have permission to invite employees",
          code: "FORBIDDEN",
        });
        return c.json(problem, 403, {
          "Content-Type": "application/problem+json",
        });
      }

      const { id } = parseParams(c, IdParamSchema, {
        detail: "Invitation not found",
      });

      // Checked before the link is replaced: a link that cannot be mailed
      // must not stop working in its place.
      if (!mailPort || !appUrl) {
        throw new AppError({
          status: 503,
          title: "Service Unavailable",
          code: "MAIL_NOT_CONFIGURED",
          detail:
            "Invitation emails are off: APP_URL or SMTP is not configured",
        });
      }
      const sender = mailPort;
      const baseUrl = appUrl;

      const rotated = await withTenant(
        sql,
        { organizationId: user.organizationId, userId: user.id },
        async (tx) => {
          const target = await invitationRepo.lockForResend(tx, id);
          if (!target) {
            throw new NotFoundError({ detail: "Invitation not found" });
          }
          if (INTERACTIVE_ONLY_INVITE_ROLES.has(target.role)) {
            requireInteractiveSession(c);
          }
          if (!target.pending) {
            throw new ConflictError({
              code: INVITATION_NOT_PENDING_CODE,
              detail: "This invitation can no longer be sent again",
            });
          }

          const next = await invitationRepo.rotateToken(tx, id);
          // No PII: the invitation id identifies the invitee.
          await auditRepo.log(tx, {
            actorId: user.id,
            action: "invitation.resend",
            resourceType: "invitation",
            resourceId: id,
            metadata: { role: target.role },
          });
          return { ...next, email: target.email };
        },
      );

      const [org] = await sql<{ name: string; defaultLocale: string }[]>`
        SELECT name, default_locale AS "defaultLocale"
        FROM organizations WHERE id = ${user.organizationId}`;
      const message = invitationEmail(
        baseUrl,
        org?.defaultLocale,
        org?.name,
        rotated.token,
      );
      try {
        await sender.sendMail({ to: rotated.email, ...message });
      } catch (err: unknown) {
        // Only the error class: SMTP messages often quote the recipient.
        logger.error(
          { errName: err instanceof Error ? err.name : "unknown" },
          "invitation resend email failed",
        );
        throw new AppError({
          status: 502,
          title: "Bad Gateway",
          code: "INVITATION_EMAIL_FAILED",
          detail:
            "The invitation email could not be sent. The earlier link no longer works; send the invitation again.",
        });
      }

      return c.json({
        id,
        expiresAt: rotated.expiresAt.toISOString(),
      });
    },
  );
}
