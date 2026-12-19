import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  createProblemDetails,
  AUDITOR_ACCESS_ERROR_CODES,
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
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import {
  createInvitationRateLimiters,
  type InvitationRateLimits,
} from "./invitation-rate-limits.js";
import type { AuthPort } from "../ports/auth.js";
import type { MailPort } from "../ports/mail.js";
import { logger } from "../middleware/logger.js";
import { type SessionCookieOptions } from "../lib/session-cookie.js";

export type InvitationRouteOptions = SessionCookieOptions & {
  /** Public web app URL (APP_URL), the base of invitation links. */
  appUrl?: string | undefined;
  /** Shared store of the rate limits (AUTH-001, AUTH-005). */
  rateLimitStore: RateLimitStore;
  /** Overrides of DEFAULT_INVITATION_RATE_LIMITS (tests). */
  rateLimits?: Partial<InvitationRateLimits> | undefined;
};

import type { InvitationRoutesContext } from "./invitations-context.js";
import { registerInvitationAcceptRoute } from "./invitations-accept.js";
import { registerInvitationSendRoutes } from "./invitations-send.js";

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
  const ctx: InvitationRoutesContext = {
    sql,
    authPort,
    mailPort,
    cookieOptions,
    appUrl,
    limit,
    invitationRepo,
    identityRepo,
    employeeRepo,
    auditRepo,
    auditorRepo,
    ssoRepo,
  };

  registerInvitationSendRoutes(router, ctx);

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

  registerInvitationAcceptRoute(router, ctx);

  return router;
}
