import type { MiddlewareHandler } from "hono";
import { type AuthUser, isDeviceRole } from "@librehr/contracts";
import { ForbiddenError } from "../errors/index.js";

/**
 * What a device account (the `kiosk` role, TIM-010, ADR 0005) may call. A
 * shared tablet is left unattended on a shop floor, so its session is closed
 * to everything else by default: a route that only asks for a session, or a
 * route added later, is refused here before its handler runs. The role's
 * permissions (`ROLE_PERMISSIONS.kiosk`) still decide inside the handler.
 *
 * - the kiosk punch itself;
 * - `GET /v1/me`, so the web shell knows it is a kiosk and which
 *   organization it serves (no directory, no other read);
 * - the account's own sign-in surface (`/v1/auth/*`: sign out, sessions,
 *   second factor) and the public sign-in routes (SSO, accepting an
 *   invitation). These must stay reachable while a kiosk cookie is in the
 *   browser, or nobody else could sign in on that device; they act on the
 *   caller's own account only and their own checks still apply.
 */
const DEVICE_ALLOWED: readonly { method: string | null; path: RegExp }[] = [
  { method: "POST", path: /^\/v1\/time\/kiosk\/clock$/ },
  { method: "GET", path: /^\/v1\/me$/ },
  { method: null, path: /^\/v1\/(auth|sso)(\/|$)/ },
  { method: "POST", path: /^\/v1\/invitations\/accept$/ },
  { method: "GET", path: /^\/v1\/invitations\/[^/]+$/ },
];

/** Whether a device-role session may call `method path`. */
export function deviceRoleAllows(method: string, path: string): boolean {
  // Health probes and anything else outside the versioned API carry no data.
  if (!path.startsWith("/v1/")) return true;
  const verb = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  return DEVICE_ALLOWED.some(
    (a) => (a.method === null || a.method === verb) && a.path.test(path),
  );
}

/**
 * Refuses every request of a device-role session (or of a token owned by a
 * device account) outside {@link deviceRoleAllows}. Other roles and
 * unauthenticated requests pass through untouched.
 */
export const deviceRoleMiddleware: MiddlewareHandler = async (c, next) => {
  const user = (c.get as (key: string) => unknown)("user") as
    AuthUser | undefined;
  if (
    user &&
    isDeviceRole(user.role) &&
    !deviceRoleAllows(c.req.method, c.req.path)
  ) {
    throw new ForbiddenError({
      code: "DEVICE_ROLE_FORBIDDEN",
      detail: "A kiosk account can only operate the kiosk",
    });
  }
  await next();
};
