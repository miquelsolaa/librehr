// Accept-invitation endpoint, split from invitations.ts.
import {
  type AuthUser,
  createProblemDetails,
  AcceptInvitationRequestSchema,
  isDeviceRole,
  roleHasEmployeeRecord,
} from "@librehr/contracts";
import {
  AuditorAccessRepository,
  LastAdminRepository,
  withTenant,
} from "@librehr/db";
import {
  AppError,
  LastAdminError,
  SsoBreakGlassRequiredError,
  SsoRequiredError,
  UnauthorizedError,
} from "../errors/index.js";
import { parseJsonBody } from "../lib/validate.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { setSessionCookie } from "../lib/session-cookie.js";
import type { Hono } from "hono";
import type { InvitationRoutesContext } from "./invitations-context.js";
import { queueWebhookEvent } from "../lib/webhook-outbox.js";

export function registerInvitationAcceptRoute(
  router: Hono,
  ctx: InvitationRoutesContext,
): void {
  const {
    sql,
    authPort,
    cookieOptions,
    limit,
    invitationRepo,
    identityRepo,
    employeeRepo,
    auditRepo,
    auditorRepo,
    ssoRepo,
  } = ctx;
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

    // Accounts store addresses in lower case (AUTH-001, 0081).
    const inviteEmail = invite.email.trim().toLowerCase();
    const existing = await sql<{ password_hash: string | null }[]>`
      SELECT password_hash FROM users WHERE email = ${inviteEmail} LIMIT 1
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
          VALUES (${inviteEmail}, ${name}, ${passwordHash}, true)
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
            SELECT id, email, name, password_hash, two_factor_enabled FROM users
            WHERE email = ${inviteEmail} FOR UPDATE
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
            WHERE id = ${account.id} AND email = ${inviteEmail}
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
          (await auditorRepo.auditorMembershipChangedAfter(
            tx,
            user.id,
            accepted.createdAt,
          )) ||
          (await new AuditorAccessRepository(
            "kiosk",
          ).auditorMembershipChangedAfter(tx, user.id, accepted.createdAt))
        ) {
          throw new AppError({
            status: 400,
            title: "Invalid Invitation",
            code: "INVALID_INVITATION",
            detail: "This invitation is invalid, expired, or already used.",
          });
        }

        // Accepting a non-admin invitation demotes an existing admin: never
        // the last break-glass admin of an organization that requires SSO
        // (AUTH-004), nor the organization's last active admin. Throwing
        // rolls the acceptance back.
        if (invite.role !== "admin") {
          if (await ssoRepo.isLastBreakGlassAdmin(tx, user.id))
            throw new SsoBreakGlassRequiredError();
          if (await new LastAdminRepository().isLastActiveAdmin(tx, user.id))
            throw new LastAdminError();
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

          const created = await employeeRepo.create(tx, {
            userId: user.id,
            firstName,
            lastName,
            email: user.email,
            // Null only when the department was deleted since the invite.
            departmentId: accepted.departmentId,
          });
          await queueWebhookEvent(tx, "employee.created", {
            employeeId: created.id,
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
}
