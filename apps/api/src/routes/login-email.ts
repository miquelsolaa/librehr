import { Hono, type Context } from "hono";
import type { Sql } from "postgres";
import {
  LoginEmailChangeConfirmSchema,
  LoginEmailChangeRequestSchema,
} from "@librehr/contracts";
import {
  AppError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
} from "../errors/index.js";
import {
  confirmLoginEmailChange,
  issueLoginEmailChange,
} from "../lib/login-email-change.js";
import { sendLoginEmailChangeMail } from "../lib/login-email-change-mail.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import {
  clearSessionCookie,
  type SessionCookieOptions,
} from "../lib/session-cookie.js";
import { parseJsonBody } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { requireInteractiveSession } from "../middleware/pat-scopes.js";
import {
  createRateLimiter,
  createUserRateLimiter,
  rateLimitExceeded,
} from "../middleware/rate-limit.js";
import type { AuthSession } from "../ports/auth.js";
import type { MailPort } from "../ports/mail.js";

interface LoginEmailRouteOptions extends SessionCookieOptions {
  rateLimitStore: RateLimitStore;
  mailPort?: MailPort | undefined;
  appUrl?: string | undefined;
}

function interactiveSession(c: Context): AuthSession {
  requireInteractiveSession(c);
  const session = (c.get as (key: string) => unknown)("session") as
    AuthSession | undefined;
  if (!session) throw new UnauthorizedError();
  return session;
}

export function createLoginEmailRoutes(
  sql: Sql,
  options: LoginEmailRouteOptions,
) {
  const router = new Hono();
  const { rateLimitStore: store, trustProxy, mailPort, appUrl } = options;
  const minute = 60_000;
  const perIp = (name: string) =>
    createRateLimiter({
      name: `auth.login-email.${name}.ip`,
      store,
      trustProxy,
      windowMs: minute,
      max: 30,
    });
  const perUser = (name: string, max: number) =>
    createUserRateLimiter(
      `auth.login-email.${name}.user`,
      store,
      { windowMs: minute, max },
      trustProxy,
    );

  router.post(
    "/email",
    requireAuth,
    perIp("issue"),
    perUser("issue", 5),
    async (c) => {
      const session = interactiveSession(c);
      const {
        newEmail,
        currentPassword,
        locale = "ca",
      } = await parseJsonBody(c, LoginEmailChangeRequestSchema, {
        status: 422,
      });
      if (!mailPort || !appUrl) {
        throw new AppError({
          status: 503,
          title: "Service Unavailable",
          code: "EMAIL_UNAVAILABLE",
          detail: "Email is not configured on this instance",
        });
      }
      const result = await issueLoginEmailChange(
        sql,
        session,
        newEmail,
        currentPassword,
      );
      if (result.status === "capped") return rateLimitExceeded(c, 60 * minute);
      sendLoginEmailChangeMail(mailPort, appUrl, locale, {
        ...result,
        newEmail,
      });
      return c.json({ success: true }, 202);
    },
  );

  router.post(
    "/email/confirm",
    requireAuth,
    perIp("confirm"),
    perUser("confirm", 10),
    async (c) => {
      const session = interactiveSession(c);
      const { token } = await parseJsonBody(c, LoginEmailChangeConfirmSchema, {
        status: 422,
      });
      const result = await confirmLoginEmailChange(sql, session, token);
      if (result === "conflict") {
        throw new ConflictError({
          code: "LOGIN_EMAIL_IN_USE",
          detail: "The new login email is already in use",
        });
      }
      if (result === "invalid") {
        throw new NotFoundError({
          code: "LOGIN_EMAIL_LINK_INVALID",
          detail: "The confirmation link is invalid, used or expired",
        });
      }
      clearSessionCookie(c, options);
      return c.json({ success: true });
    },
  );

  return router;
}
