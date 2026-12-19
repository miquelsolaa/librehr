import type { MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import { isDeviceRole } from "@librehr/contracts";
import { ForbiddenError } from "../errors/index.js";
import {
  TWO_FACTOR_ENROLMENT_REQUIRED,
  enrolmentRequired,
  loadTwoFactorState,
} from "../lib/two-factor-enforcement.js";

type Verb = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * What an interactive session may still call while its organization requires
 * 2FA and the account has not enrolled (AUTH-003): enough to enrol, to leave
 * and to contain a leaked credential, nothing that reads or changes HR data
 * or the organization's settings. Exact routes, as registered: a route added
 * later under `/v1/auth` or `/v1/sso` stays closed, and
 * test/two-factor-enrolment-routes.test.ts fails until it is classified.
 *
 * - `GET /v1/me`, which carries `twoFactorEnrolmentRequired` so the web
 *   shell can send the person to enrolment;
 * - the public sign-in and recovery routes (password sign-in and 2FA
 *   verify, password reset, email verification links, the Business SSO
 *   sign-in, invitations): a blocked cookie must not stop anyone from
 *   signing in again on the same browser;
 * - enrolling (2FA setup and enable) and signing out;
 * - listing and ending the account's own sessions (one, or all others), and
 *   listing and revoking its own personal access tokens, so a blocked member
 *   can still cut off a leaked session or token. Creating a token stays
 *   closed.
 *
 * Not here on purpose: the SSO configuration routes (admin settings), 2FA
 * disable, asking for an email verification link, and everything else.
 */
export const ENROLMENT_ALLOWED_ROUTES: readonly (readonly [Verb, string])[] = [
  ["GET", "/v1/me"],
  ["POST", "/v1/auth/sign-in"],
  ["POST", "/v1/auth/2fa/verify"],
  ["POST", "/v1/auth/password-reset"],
  ["POST", "/v1/auth/password-reset/confirm"],
  ["POST", "/v1/auth/email-verification/confirm"],
  ["POST", "/v1/auth/2fa/setup"],
  ["POST", "/v1/auth/2fa/enable"],
  ["POST", "/v1/auth/sign-out"],
  ["GET", "/v1/auth/sessions"],
  ["DELETE", "/v1/auth/sessions"],
  ["DELETE", "/v1/auth/sessions/:id"],
  ["GET", "/v1/tokens"],
  ["DELETE", "/v1/tokens/:id"],
  ["POST", "/v1/sso/authorize"],
  ["GET", "/v1/sso/callback"],
  ["POST", "/v1/invitations/accept"],
  ["GET", "/v1/invitations/:token"],
];

/** `/v1/tokens/:id` -> /^\/v1\/tokens\/[^/]+$/ (one path segment per param). */
function templatePattern(template: string): RegExp {
  const source = template
    .split("/")
    .map((part) =>
      part.startsWith(":")
        ? "[^/]+"
        : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("\\/");
  return new RegExp(`^${source}$`);
}

const ENROLMENT_ALLOWED = ENROLMENT_ALLOWED_ROUTES.map(([method, route]) => ({
  method,
  path: templatePattern(route),
}));

/** Whether a session that still has to enrol 2FA may call `method path`. */
export function twoFactorEnrolmentAllows(
  method: string,
  path: string,
): boolean {
  if (!path.startsWith("/v1/")) return true;
  const verb = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  return ENROLMENT_ALLOWED.some((a) => a.method === verb && a.path.test(path));
}

/**
 * Enforces the organization's "Require 2FA" setting on every authenticated
 * request. A personal access token of an account that has not enrolled is
 * refused outright, whatever the route: a token skips the second factor by
 * design, so it must not outlive a policy that demands one (enrolling then
 * revokes the account's tokens anyway, issue #35). Device accounts and
 * unauthenticated requests pass through.
 */
export function createTwoFactorEnforcementMiddleware(
  sql: Sql,
): MiddlewareHandler {
  return async (c, next) => {
    const user = c.get("user");
    if (!user || isDeviceRole(user.role) || !c.req.path.startsWith("/v1/")) {
      return next();
    }
    const viaToken = c.get("patId") !== undefined;
    // Sessions carry the account's live enrolment from the session lookup,
    // so an enrolled member costs no extra query.
    if (!viaToken && user.twoFactorEnabled === true) return next();
    if (!viaToken && twoFactorEnrolmentAllows(c.req.method, c.req.path)) {
      return next();
    }
    const state = await loadTwoFactorState(sql, user);
    if (enrolmentRequired({ role: user.role, ...state })) {
      throw new ForbiddenError({
        code: TWO_FACTOR_ENROLMENT_REQUIRED,
        detail:
          "Your organization requires two-factor authentication; set it up to continue",
      });
    }
    return next();
  };
}
