import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  CreateInvitationRequestSchema,
  AcceptInvitationRequestSchema,
  AUDITOR_ACCESS_ERROR_CODES,
  INVITATION_NOT_PENDING_CODE,
  isDeviceRole,
  roleHasEmployeeRecord,
} from "@librehr/contracts";
import {
  withTenant,
  InvitationRepository,
  IdentityRepository,
  EmployeeRepository,
  AuditRepository,
  AuditorAccessRepository,
  SsoRepository,
} from "@librehr/db";
import {
  AppError,
  ConflictError,
  NotFoundError,
  SsoBreakGlassRequiredError,
  SsoRequiredError,
  UnauthorizedError,
} from "../errors/index.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { requireInteractiveSession } from "../middleware/pat-scopes.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import {
  createInvitationRateLimiters,
  type InvitationRateLimits,
} from "./invitation-rate-limits.js";
import { can } from "../policies/can.js";
import type { AuthPort } from "../ports/auth.js";
import type { MailPort } from "../ports/mail.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { invitationEmail } from "../lib/invitation-email.js";
import { logger } from "../middleware/logger.js";
import { resolveAuditorAccessEnd } from "../lib/auditor-access.js";
import { requireDepartmentInTenant } from "../lib/primary-department.js";
import {
  setSessionCookie,
  type SessionCookieOptions,
} from "../lib/session-cookie.js";

/** Roles whose invitation grants access control: interactive sessions only. */
const INTERACTIVE_ONLY_INVITE_ROLES: ReadonlySet<string> = new Set([
  "admin",
  "auditor",
  // TIM-010: a kiosk invitation hands a device a session of the organization.
  "kiosk",
]);

export type InvitationRouteOptions = SessionCookieOptions & {
  /** Public web app URL (APP_URL), the base of invitation links. */
  appUrl?: string | undefined;
  /** Shared store of the rate limits (AUTH-001, AUTH-005). */
  rateLimitStore: RateLimitStore;
  /** Overrides of DEFAULT_INVITATION_RATE_LIMITS (tests). */
  rateLimits?: Partial<InvitationRateLimits> | undefined;
};

export function createInvitationRoutes(
  sql: Sql,
  authPort: AuthPort,
  mailPort: MailPort | undefined,
  cookieOptions: InvitationRouteOptions,
) {
  const { appUrl, rateLimitStore: store, trustProxy } = cookieOptions;
  const limit = createInvitationRateLimiters(store, {
    trustProxy,
    limits: cookieOptions.rateLimits,
  });
  if (mailPort && !appUrl) {
    logger.warn("invitation emails are off: APP_URL is not configured");
  }
  const router = new Hono();
  const invitationRepo = new InvitationRepository();
  const identityRepo = new IdentityRepository();
  const employeeRepo = new EmployeeRepository();
  const auditRepo = new AuditRepository();
  const auditorRepo = new AuditorAccessRepository();
  const ssoRepo = new SsoRepository();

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

  router.get("/invitations/:token", limit.lookup, async (c) => {
    const token = c.req.param("token");

    const invite = await identityRepo.invitation(sql, token);
    if (!invite) {
      const problem = createProblemDetails({
        status: 404,
        title: "Invitation Not Found",
        detail: "The invitation token is invalid or has expired",
        code: "INVITATION_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    if (new Date(invite.expiresAt).getTime() < Date.now()) {
      const problem = createProblemDetails({
        status: 410,
        title: "Invitation Expired",
        detail: "This invitation has expired. Please request a new invite.",
        code: "INVITATION_EXPIRED",
      });
      return c.json(problem, 410, {
        "Content-Type": "application/problem+json",
      });
    }

    if (invite.acceptedAt) {
      const problem = createProblemDetails({
        status: 410,
        title: "Invitation Already Accepted",
        detail: "This invitation has already been used.",
        code: "INVITATION_ALREADY_ACCEPTED",
      });
      return c.json(problem, 410, {
        "Content-Type": "application/problem+json",
      });
    }

    // TIM-008: an auditor invitation whose access period has already ended
    // cannot be accepted (see markAccepted); say so specifically.
    const accessExpiresAt = await withTenant(
      sql,
      { organizationId: invite.organizationId },
      (tx) => invitationRepo.accessExpiresAt(tx, invite.id),
    );
    if (accessExpiresAt && accessExpiresAt.getTime() <= Date.now()) {
      const problem = createProblemDetails({
        status: 410,
        title: "Invitation Access Expired",
        detail:
          "The access period this invitation grants has ended. Please request a new invite.",
        code: AUDITOR_ACCESS_ERROR_CODES.invitationAccessExpired,
      });
      return c.json(problem, 410, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json({
      email: invite.email,
      role: invite.role,
      orgName: invite.organizationName,
      expiresAt: new Date(invite.expiresAt).toISOString(),
    });
  });

  router.post("/invitations/accept", limit.accept, async (c) => {
    const input = await parseJsonBody(c, AcceptInvitationRequestSchema, {
      code: "VALIDATION_FAILED",
    });

    const { token, name, password } = input;
    const invite = await identityRepo.invitation(sql, token);
    if (
      !invite ||
      invite.acceptedAt ||
      new Date(invite.expiresAt).getTime() < Date.now()
    ) {
      const problem = createProblemDetails({
        status: 400,
        title: "Invalid Invitation",
        detail: "This invitation is invalid, expired, or already used.",
        code: "INVALID_INVITATION",
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }

    const existing = await sql<{ password_hash: string | null }[]>`
      SELECT password_hash FROM users WHERE email = ${invite.email} LIMIT 1
    `;
    if (
      existing[0] &&
      !(await verifyPassword(password, existing[0].password_hash))
    ) {
      return c.json(
        createProblemDetails({
          status: 401,
          title: "Unauthorized",
          detail: "Invalid email or password",
          code: "INVALID_CREDENTIALS",
        }),
        401,
        { "Content-Type": "application/problem+json" },
      );
    }
    const passwordHash = await hashPassword(password);

    // Process acceptance in a tenant transaction
    const authUser = await withTenant(
      sql,
      { organizationId: invite.organizationId },
      async (tx) => {
        // 1. Mark invitation accepted. An auditor invitation whose access
        // end date (TIM-008) has passed is refused like an expired link.
        const accepted = await invitationRepo.markAccepted(tx, invite.id);
        if (!accepted) return null;

        // 2. Create or find User
        const userRows = await tx<
          {
            id: string;
            email: string;
            name: string;
            password_hash: string | null;
            two_factor_enabled: boolean;
          }[]
        >`
          INSERT INTO users (email, name, password_hash, email_verified)
          VALUES (${invite.email}, ${name}, ${passwordHash}, true)
          ON CONFLICT (email) DO NOTHING
          RETURNING id, email, name, password_hash, two_factor_enabled
        `;
        let user = userRows[0];
        if (!user) {
          const rows = await tx<
            {
              id: string;
              email: string;
              name: string;
              password_hash: string | null;
              two_factor_enabled: boolean;
            }[]
          >`
            SELECT id, email, name, password_hash, two_factor_enabled FROM users WHERE email = ${invite.email} FOR UPDATE
          `;
          const account = rows[0];
          if (
            !account ||
            !(await verifyPassword(password, account.password_hash))
          )
            // The account's password changed between the pre-check and this
            // locked read: answer like the pre-check instead of a 500.
            throw new UnauthorizedError({
              detail: "Invalid email or password",
              code: "INVALID_CREDENTIALS",
            });
          user = account;
          // Accepting a link that only reached this mailbox proves it
          // (AUTH-001): new accounts are inserted verified, and so an
          // existing account whose email is the invited one becomes verified.
          // Audited like a confirmed link (librehr_auth_verify_email), ids
          // only, in the inviting organization.
          const newlyVerified = await tx`
            UPDATE users SET email_verified = true, updated_at = now()
            WHERE id = ${account.id} AND email = ${invite.email}
              AND NOT email_verified
          `;
          if (newlyVerified.count > 0) {
            await auditRepo.log(tx, {
              actorId: account.id,
              action: "auth.email_verified",
              resourceType: "user",
              resourceId: account.id,
              metadata: { via: "invitation" },
            });
          }
        }

        // 3. TIM-008: an invitation older than the last access change of an
        // existing auditor membership is stale. The admin has since revoked,
        // shortened or extended that access, and accepting must not rewrite
        // it. Revoking or shortening also expires pending invitations
        // outright; this check covers every other order of events. Throwing
        // rolls the acceptance back, so the invitation stays unused.
        if (
          await auditorRepo.auditorMembershipChangedAfter(
            tx,
            user.id,
            accepted.createdAt,
          )
        ) {
          throw new AppError({
            status: 400,
            title: "Invalid Invitation",
            code: "INVALID_INVITATION",
            detail: "This invitation is invalid, expired, or already used.",
          });
        }

        // AUTH-004: accepting a non-admin invitation demotes an existing
        // admin; it must not remove the last break-glass admin of an
        // organization that requires SSO. Throwing rolls the acceptance back.
        if (
          invite.role !== "admin" &&
          (await ssoRepo.isLastBreakGlassAdmin(tx, user.id))
        ) {
          throw new SsoBreakGlassRequiredError();
        }

        // TIM-010 (ADR 0005): a kiosk account is a device, never a person.
        // An account that already has an employee record here must not be
        // turned into one (it would keep that record and lose its role).
        if (
          isDeviceRole(invite.role) &&
          (await employeeRepo.findByUserId(tx, user.id))
        ) {
          throw new AppError({
            status: 400,
            title: "Invalid Invitation",
            code: "INVALID_INVITATION",
            detail: "This invitation is invalid, expired, or already used.",
          });
        }

        // 4. Create Membership. The access end date follows the role: set
        // for auditors, cleared for every other role (migration 0029 CHECK).
        await tx`
          INSERT INTO memberships (organization_id, user_id, role, access_expires_at)
          VALUES (${invite.organizationId}, ${user.id}, ${invite.role}, ${accepted.accessExpiresAt})
          ON CONFLICT (organization_id, user_id) DO UPDATE
          SET role = EXCLUDED.role, access_expires_at = EXCLUDED.access_expires_at
        `;

        // 5. Create the Employee record, unless this user already has one
        // in the organization (a role change or a re-invite): that record
        // is reused untouched, whatever its status, so accepting never
        // reinstates a terminated employee (employees_org_user_uidx, 0074).
        // Auditors (TIM-008) only get read access and kiosks (TIM-010) are
        // devices: neither is employed, so they must not appear in time
        // exports or headcount.
        if (
          roleHasEmployeeRecord(invite.role) &&
          !(await employeeRepo.findByUserId(tx, user.id))
        ) {
          const nameParts = name.trim().split(" ");
          const firstName = nameParts[0] ?? name;
          const lastName = nameParts.slice(1).join(" ") || "Employee";

          await employeeRepo.create(tx, {
            userId: user.id,
            firstName,
            lastName,
            email: user.email,
            // Null only when the department was deleted since the invite.
            departmentId: accepted.departmentId,
          });
        }

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "invitation.accept",
          resourceType: "invitation",
          resourceId: invite.id,
        });

        const authUser: AuthUser = {
          id: user.id,
          email: user.email,
          name: user.name,
          role: invite.role,
          organizationId: invite.organizationId,
        };

        return {
          ...authUser,
          passwordHash: user.password_hash ?? undefined,
          twoFactorEnabled: user.two_factor_enabled,
        };
      },
    );

    if (!authUser) {
      return c.json(
        createProblemDetails({
          status: 400,
          title: "Invalid Invitation",
          detail: "This invitation is invalid, expired, or already used.",
          code: "INVALID_INVITATION",
        }),
        400,
        { "Content-Type": "application/problem+json" },
      );
    }
    // Existing accounts must complete their second factor on the sign-in flow.
    const requireSignIn = async () => {
      if (
        await authPort.requiresSsoForOrganization?.(authUser.organizationId)
      ) {
        throw new SsoRequiredError();
      }
      return c.json({ requiresSignIn: true });
    };
    if (authUser.twoFactorEnabled) return requireSignIn();

    // AUTH-004: in an organization that requires SSO, the acceptance above
    // has committed and createSession throws SsoRequiredError (403
    // SSO_REQUIRED); the client continues with single sign-on. That includes
    // break-glass admins: accepting checks no second factor and writes no
    // break-glass audit entry, so they sign in through /auth/sign-in instead.
    const session = await authPort.createSession(authUser, {
      allowBreakGlass: false,
    });
    if (!session) {
      const [current] = await sql<{ enabled: boolean }[]>`
        SELECT two_factor_enabled AS enabled FROM users WHERE id = ${authUser.id}`;
      if (current?.enabled) return requireSignIn();
      throw new UnauthorizedError({
        code: "INVALID_INVITATION",
        detail: "This invitation is invalid, expired, or already used.",
      });
    }
    // The session lives only in the httpOnly cookie (AUTH-001/002).
    setSessionCookie(c, session.token, session.expiresAt, cookieOptions);
    return c.json({
      user: session.user,
      expiresAt: session.expiresAt.toISOString(),
    });
  });

  return router;
}
