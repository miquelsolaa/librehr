import type { Context, MiddlewareHandler } from "hono";
import { ForbiddenError } from "../errors/index.js";
import { patRouteScope } from "./pat-scope-table.js";

/**
 * Personal access token scopes (ADM-006), as offered by the token settings
 * page. A token never grants more than its owner's role: scopes only narrow
 * what the role-based policies would otherwise allow.
 *
 * The surface is an allow-list (pat-scope-table.ts): every route a token may
 * call is listed there with the scope it needs, and anything else, present
 * or future, is refused. `admin` includes `write`, and `write` includes
 * `read`.
 *
 * Tokens authenticate without a second factor by design (they are for
 * non-interactive API clients), so credential and account-security
 * endpoints are never reachable with a token, whatever its scopes. Where
 * only some requests to an endpoint are interactive-only (an auditor
 * or admin invitation), the route calls {@link requireInteractiveSession}.
 */
export const PAT_SCOPES = ["read", "write", "admin"] as const;

/** Normalizes stored scopes (jsonb array, or legacy JSON text) to strings. */
export function normalizePatScopes(raw: unknown): string[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(value)
    ? value.filter((s): s is string => typeof s === "string")
    : [];
}

/** Whether a token with these scopes may call `method path`. */
export function patScopeAllows(
  scopes: readonly string[],
  method: string,
  path: string,
): boolean {
  // Default deny (SEC-8, D-3): paths outside /v1, interactive-only groups
  // and routes nobody classified all resolve to "none".
  switch (patRouteScope(method, path)) {
    case "read":
      return PAT_SCOPES.some((s) => scopes.includes(s));
    case "write":
      return scopes.includes("write") || scopes.includes("admin");
    case "admin":
      return scopes.includes("admin");
    case "none":
      return false;
  }
}

const tokenScopeInsufficient = () =>
  new ForbiddenError({
    code: "TOKEN_SCOPE_INSUFFICIENT",
    detail: "This access token's scopes do not allow this request",
  });

/** Whether the auth middleware resolved this request from a token. */
const isTokenRequest = (c: Context): boolean =>
  Boolean((c.get as (key: string) => unknown)("patId"));

/** The scopes of the token this request was authenticated with. */
const getPatScopes = (c: Context): string[] =>
  normalizePatScopes((c.get as (key: string) => unknown)("patScopes"));

/**
 * Refuses a request authenticated with a personal access token, with the
 * same 403 as the interactive-only route groups above. For endpoints where
 * only some requests need an interactive session, decided from the body.
 *
 * @example
 * if (body.role === "auditor") requireInteractiveSession(c);
 */
export function requireInteractiveSession(c: Context): void {
  if (isTokenRequest(c)) throw tokenScopeInsufficient();
}

/**
 * Enforces token scopes for requests the auth middleware resolved from a
 * personal access token (it sets `patId` and `patScopes`). Session requests
 * pass through untouched.
 */
export const patScopeMiddleware: MiddlewareHandler = async (c, next) => {
  if (isTokenRequest(c)) {
    if (!patScopeAllows(getPatScopes(c), c.req.method, c.req.path)) {
      throw tokenScopeInsufficient();
    }
  }
  await next();
};
