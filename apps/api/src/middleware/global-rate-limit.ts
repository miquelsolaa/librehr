import type { MiddlewareHandler } from "hono";
import type { AuthUser } from "@librehr/contracts";
import { clientIp, rateLimitAddress } from "../lib/client-ip.js";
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

/**
 * API-wide request ceiling, a coarse backstop behind the per-route limits
 * (sec-edge decision D8). It counts in process memory, per replica, and
 * never touches Postgres: a write per request would cost latency on every
 * route, and the ceiling (and the health probes it skips) keeps working
 * while the database is down. With N replicas a client can therefore make
 * up to N times the limit; that is fine for a backstop.
 *
 * It must run after the session/token middleware: a signed-in request is
 * counted against its user, from any address, so colleagues behind one
 * office NAT never share a budget. Only anonymous requests are counted per
 * client address (IPv6 per /64, see lib/client-ip.ts).
 */
export function createGlobalRateLimiter(
  options: GlobalRateLimitOptions,
): MiddlewareHandler {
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

  return async (c, next) => {
    if (EXEMPT_PATHS.has(c.req.path)) return next();

    const user = (c.get as (key: string) => unknown)("user") as
      AuthUser | undefined;
    let retryInMs: number | null = null;
    if (user) {
      if (userPerMinute > 0) retryInMs = hit(`u:${user.id}`, userPerMinute);
    } else if (ipPerMinute > 0) {
      const ip = rateLimitAddress(clientIp(c, trustProxy));
      retryInMs = hit(`ip:${ip}`, ipPerMinute);
    }
    if (retryInMs !== null) return rateLimitExceeded(c, retryInMs);

    await next();
  };
}
