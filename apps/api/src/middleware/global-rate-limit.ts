import type { Context, MiddlewareHandler } from "hono";
import type { AuthUser } from "@librehr/contracts";
import { clientIp, rateLimitAddress } from "../lib/client-ip.js";
import { readSessionCookie } from "../lib/session-cookie.js";
import { rateLimitExceeded } from "./rate-limit.js";

/** Default API-wide ceiling per signed-in user (API_RATE_LIMIT_USER_PER_MIN). */
export const DEFAULT_GLOBAL_USER_PER_MIN = 600;
/** Default API-wide ceiling per anonymous client address (API_RATE_LIMIT_IP_PER_MIN). */
export const DEFAULT_GLOBAL_IP_PER_MIN = 300;

const WINDOW_MS = 60_000;
const DEFAULT_MAX_KEYS = 50_000;

/** Probes of the orchestrator; they must answer while the API is under load. */
const EXEMPT_PATHS = new Set(["/healthz", "/readyz"]);

export interface GlobalRateLimitOptions {
  /** Requests per minute per signed-in user; 0 turns this ceiling off. */
  userPerMinute: number;
  /** Requests per minute per anonymous client address; 0 turns it off. */
  ipPerMinute: number;
  /** Trusted reverse-proxy hops (TRUST_PROXY); 0 ignores X-Forwarded-For. */
  trustProxy?: number | undefined;
  /** Bound on the number of counters kept (default 50 000). */
  maxKeys?: number | undefined;
  /** Clock in ms (tests). */
  now?: (() => number) | undefined;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export interface GlobalRateLimiters {
  /** Mount before the session/token middleware. */
  beforeAuth: MiddlewareHandler;
  /** Mount right after the session/token middleware. */
  afterAuth: MiddlewareHandler;
}

/**
 * Same rule as createAuthMiddleware: a Bearer header, or with no
 * Authorization header at all, the session cookie.
 */
function carriesCredential(c: Context): boolean {
  const header = c.req.header("authorization");
  if (header !== undefined) return header.startsWith("Bearer ");
  return readSessionCookie(c) !== undefined;
}

/**
 * API-wide request ceiling, a coarse backstop behind the per-route limits
 * (sec-edge decision D8). It counts in process memory, per replica, and
 * never touches Postgres: a write per request would cost latency on every
 * route, and the ceiling (and the health probes it skips) keeps working
 * while the database is down. With N replicas a client can therefore make
 * up to N times the limit; that is fine for a backstop.
 *
 * `afterAuth` runs after the session/token middleware: a signed-in request
 * is counted against its user, from any address, so colleagues behind one
 * office NAT never share a budget. Only anonymous requests are counted per
 * client address (IPv6 per /64, see lib/client-ip.ts).
 *
 * `beforeAuth` sheds a flood of junk credentials before it costs a session
 * or token lookup: requests whose credential did not resolve to a user are
 * counted per address, and once that count reaches the per-address limit,
 * further requests carrying a credential from that address get 429 without
 * a database lookup. Valid credentials never add to that count.
 */
export function createGlobalRateLimiter(
  options: GlobalRateLimitOptions,
): GlobalRateLimiters {
  const { userPerMinute, ipPerMinute } = options;
  const trustProxy = options.trustProxy ?? 0;
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const now = options.now ?? Date.now;
  // Insertion order is window-start order, because a bucket is re-inserted
  // when its window restarts. Evicting the first entry therefore drops the
  // oldest window, the one most likely to have expired already.
  const buckets = new Map<string, Bucket>();

  const hit = (key: string, max: number): number | null => {
    const t = now();
    let bucket = buckets.get(key);
    if (bucket === undefined || bucket.resetAt <= t) {
      buckets.delete(key);
      if (buckets.size >= maxKeys) {
        const oldest = buckets.keys().next();
        if (!oldest.done) buckets.delete(oldest.value);
      }
      bucket = { count: 0, resetAt: t + WINDOW_MS };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    return bucket.count > max ? bucket.resetAt - t : null;
  };

  const addressOf = (c: Context) => rateLimitAddress(clientIp(c, trustProxy));

  const beforeAuth: MiddlewareHandler = async (c, next) => {
    if (ipPerMinute > 0 && !EXEMPT_PATHS.has(c.req.path)) {
      if (carriesCredential(c)) {
        const bucket = buckets.get(`bad:${addressOf(c)}`);
        const t = now();
        if (bucket && bucket.resetAt > t && bucket.count >= ipPerMinute) {
          return rateLimitExceeded(c, bucket.resetAt - t);
        }
      }
    }
    await next();
  };

  const afterAuth: MiddlewareHandler = async (c, next) => {
    if (EXEMPT_PATHS.has(c.req.path)) return next();

    const user = (c.get as (key: string) => unknown)("user") as
      AuthUser | undefined;
    let retryInMs: number | null = null;
    if (user) {
      if (userPerMinute > 0) retryInMs = hit(`u:${user.id}`, userPerMinute);
    } else if (ipPerMinute > 0) {
      const ip = addressOf(c);
      if (carriesCredential(c)) hit(`bad:${ip}`, ipPerMinute);
      retryInMs = hit(`ip:${ip}`, ipPerMinute);
    }
    if (retryInMs !== null) return rateLimitExceeded(c, retryInMs);

    await next();
  };

  return { beforeAuth, afterAuth };
}
