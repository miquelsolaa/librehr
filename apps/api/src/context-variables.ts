// Types the request-scoped values that middleware stores with `c.set(...)`,
// so handlers read them with `c.get("user")` instead of casting. Augmenting
// Hono's map (rather than threading an Env generic through every router)
// also covers helpers that take a plain `Context`.
import type { AuthUser } from "@librehr/contracts";
import type { AuthSession } from "./ports/auth.js";

declare module "hono" {
  interface ContextVariableMap {
    /** Set by the auth middleware; only defined behind `requireAuth`. */
    user: AuthUser;
    /** Set for interactive sessions; absent for personal access tokens. */
    session: AuthSession;
    /** Set when the request was authenticated with a personal access token. */
    patId: string;
    patScopes: unknown;
    requestId: string;
    organizationId: string;
  }
}
