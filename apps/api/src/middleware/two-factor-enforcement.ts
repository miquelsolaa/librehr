import type { MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import { isDeviceRole } from "@librehr/contracts";
import { ForbiddenError } from "../errors/index.js";
import {
  TWO_FACTOR_ENROLMENT_REQUIRED,
  enrolmentRequired,
  loadTwoFactorState,
} from "../lib/two-factor-enforcement.js";

/**
 * What an interactive session may still call while its organization requires
 * 2FA and the account has not enrolled (AUTH-003): enough to enrol and to
 * leave, nothing that reads or changes HR data.
 *
 * - `GET /v1/me`, which carries `twoFactorEnrolmentRequired` so the web
 *   shell can send the person to enrolment;
 * - the account's own sign-in surface (`/v1/auth/*`: 2FA setup, enable and
 *   verify, sign out, listing and revoking its sessions) and the public
 *   sign-in routes (SSO, invitations). A blocked cookie must not stop
 *   anyone from signing in again on the same browser; these routes act on
 *   the caller's own account and keep their own checks.
 */
const ENROLMENT_ALLOWED: readonly { method: string | null; path: RegExp }[] = [
  { method: "GET", path: /^\/v1\/me$/ },
  { method: null, path: /^\/v1\/(auth|sso)(\/|$)/ },
  { method: "POST", path: /^\/v1\/invitations\/accept$/ },
  { method: "GET", path: /^\/v1\/invitations\/[^/]+$/ },
];

/** Whether a session that still has to enrol 2FA may call `method path`. */
export function twoFactorEnrolmentAllows(
  method: string,
  path: string,
): boolean {
  if (!path.startsWith("/v1/")) return true;
  const verb = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  return ENROLMENT_ALLOWED.some(
    (a) => (a.method === null || a.method === verb) && a.path.test(path),
  );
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
