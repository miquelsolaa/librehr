import type { Context } from "hono";
import { matchedRoutes } from "hono/route";

/** Logged instead of the raw path when no route handler matched (a 404). */
export const UNMATCHED_ROUTE = "unmatched";

/**
 * The route template a request matched, for logs: `/v1/invitations/:token`
 * rather than the raw path. Path parameters can be bearer credentials (the
 * invitation token) or resource ids, so logs never carry `c.req.path`.
 *
 * Middleware registered with `use()` or `all()` matches every method and is
 * skipped; the first method-specific route is the one Hono dispatches to.
 * Requests that matched only middleware (a 404, a licence guard) log
 * {@link UNMATCHED_ROUTE}.
 */
export function logPath(c: Context): string {
  const route = matchedRoutes(c).find((r) => r.method !== "ALL");
  return route?.path ?? UNMATCHED_ROUTE;
}
