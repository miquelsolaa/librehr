import type { MiddlewareHandler } from "hono";
import type { AuthUser } from "@librehr/contracts";
import { createRateLimiter } from "../middleware/rate-limit.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";

type Limit = { windowMs: number; max: number };

export interface DocumentRateLimits {
  /** Single uploads (POST /documents) per user: 30 per minute. */
  upload: Limit;
  /** Downloads per user: 120 per minute. */
  download: Limit;
  /**
   * Bulk payslip requests (up to 100 files each) per user: 20 per minute.
   * The web client sends a month-end upload as batches of up to 100 files,
   * first as a dry run and then for real, so 20 covers about 1 000 payslips
   * checked and published within one minute.
   */
  bulkPayslips: Limit;
  /** Template renders per user: 30 per minute. */
  render: Limit;
}

const minute = 60_000;

/** Operational defaults (DOC-001, DOC-004, DOC-005, DOC-007); tests override them. */
export const DEFAULT_DOCUMENT_RATE_LIMITS: DocumentRateLimits = {
  upload: { windowMs: minute, max: 30 },
  download: { windowMs: minute, max: 120 },
  bulkPayslips: { windowMs: minute, max: 20 },
  render: { windowMs: minute, max: 30 },
};

/**
 * A limiter keyed by the authenticated user alone, so a client rotating
 * addresses keeps one budget. It must run after requireAuth.
 */
export function createUserRateLimiter(
  name: string,
  store: RateLimitStore,
  limit: Limit,
  trustProxy?: number | undefined,
): MiddlewareHandler {
  return createRateLimiter({
    name,
    store,
    ...limit,
    trustProxy,
    keyBy: "account",
    account: (c) =>
      ((c.get as (key: string) => unknown)("user") as AuthUser).id,
  });
}

/**
 * Rate limiters of the document routes. Each upload or download holds the
 * whole file in memory several times over (base64 JSON, decoded buffer,
 * encryption envelope), so a loop of requests is costly; these cap it per
 * user while leaving room for heavy HR days.
 */
export function createDocumentRateLimiters(
  store: RateLimitStore,
  options: {
    trustProxy?: number | undefined;
    limits?: Partial<DocumentRateLimits> | undefined;
  } = {},
): Record<keyof DocumentRateLimits, MiddlewareHandler> {
  const { trustProxy } = options;
  const limits = { ...DEFAULT_DOCUMENT_RATE_LIMITS, ...options.limits };
  return {
    upload: createUserRateLimiter(
      "documents.upload.user",
      store,
      limits.upload,
      trustProxy,
    ),
    download: createUserRateLimiter(
      "documents.download.user",
      store,
      limits.download,
      trustProxy,
    ),
    bulkPayslips: createUserRateLimiter(
      "documents.payslips-bulk.user",
      store,
      limits.bulkPayslips,
      trustProxy,
    ),
    render: createUserRateLimiter(
      "documents.template-render.user",
      store,
      limits.render,
      trustProxy,
    ),
  };
}
