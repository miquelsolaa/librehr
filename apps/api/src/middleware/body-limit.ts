import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  BULK_PAYSLIP_MAX_REQUEST_BYTES,
  createProblemDetails,
  PAYLOAD_TOO_LARGE_CODE,
} from "@librehr/contracts";
import { MAX_FILE_SIZE_BYTES } from "@librehr/core";

const MIB = 1024 * 1024;

/** Every request body not listed in {@link BODY_LIMIT_OVERRIDES}. */
export const DEFAULT_BODY_LIMIT_BYTES = 1 * MIB;

/**
 * Room for the JSON envelope around a base64 file: the metadata fields
 * (title, filename, ids) and any whitespace a client adds.
 */
const JSON_ENVELOPE_SLACK_BYTES = 64 * 1024;

/**
 * POST /v1/documents carries one file as base64 (4 bytes per 3), so the
 * body limit follows the domain's decoded-size limit instead of a separate
 * number that could drift from it (sec-edge decision D1).
 */
export const DOCUMENT_UPLOAD_BODY_LIMIT_BYTES =
  Math.ceil((MAX_FILE_SIZE_BYTES * 4) / 3) + JSON_ENVELOPE_SLACK_BYTES;

/**
 * Month-end payslip batches (D5). Shared through contracts because the web
 * client splits larger sets into requests below this size.
 */
export const BULK_PAYSLIP_BODY_LIMIT_BYTES = BULK_PAYSLIP_MAX_REQUEST_BYTES;

/** EMP-006 CSV import: tens of thousands of rows fit well under this. */
export const EMPLOYEE_IMPORT_BODY_LIMIT_BYTES = 5 * MIB;

export interface BodyLimitOverride {
  method: string;
  /**
   * Request path including the /v1 prefix. A `:name` segment matches exactly
   * one path segment (a document id); every other segment must match as is.
   */
  path: string;
  maxBytes: number;
}

/**
 * The only routes allowed a body above the default. Kept as one small table
 * so the exceptions are easy to audit; a route-level limit cannot raise the
 * global one because the global check runs first.
 */
export const BODY_LIMIT_OVERRIDES: readonly BodyLimitOverride[] = [
  {
    method: "POST",
    path: "/v1/documents",
    maxBytes: DOCUMENT_UPLOAD_BODY_LIMIT_BYTES,
  },
  {
    method: "POST",
    path: "/v1/documents/payslips/bulk",
    maxBytes: BULK_PAYSLIP_BODY_LIMIT_BYTES,
  },
  {
    method: "POST",
    path: "/v1/employees/import",
    maxBytes: EMPLOYEE_IMPORT_BODY_LIMIT_BYTES,
  },
  {
    // DOC-001 replacement carries the same base64 file as the first upload.
    method: "POST",
    path: "/v1/documents/:id/versions",
    maxBytes: DOCUMENT_UPLOAD_BODY_LIMIT_BYTES,
  },
];

export interface BodyLimitOptions {
  defaultMaxBytes?: number | undefined;
  overrides?: readonly BodyLimitOverride[] | undefined;
}

function payloadTooLarge(c: Context) {
  return c.json(
    createProblemDetails({
      status: 413,
      title: "Payload Too Large",
      detail: "The request body exceeds the size allowed for this endpoint.",
      code: PAYLOAD_TOO_LARGE_CODE,
      traceId: (c.get("requestId") as string | undefined) || undefined,
    }),
    413,
    { "Content-Type": "application/problem+json" },
  );
}

/**
 * Refuses request bodies above a per-route size with a 413 problem+json
 * before auth, parsing or decoding run. A declared Content-Length is checked
 * up front; a chunked body is counted while it streams and refused as soon
 * as it passes the limit. Handlers must read the body through Hono
 * (`c.req.json()` and friends), which reads the counted copy.
 */
export function createBodyLimitMiddleware(
  options: BodyLimitOptions = {},
): MiddlewareHandler {
  const overrides = options.overrides ?? BODY_LIMIT_OVERRIDES;
  const limiterFor = (maxSize: number) =>
    bodyLimit({ maxSize, onError: payloadTooLarge });
  const fallback = limiterFor(
    options.defaultMaxBytes ?? DEFAULT_BODY_LIMIT_BYTES,
  );
  const exact = new Map<string, MiddlewareHandler>();
  const templated: {
    method: string;
    segments: string[];
    limiter: MiddlewareHandler;
  }[] = [];
  for (const o of overrides) {
    const limiter = limiterFor(o.maxBytes);
    if (o.path.includes("/:")) {
      templated.push({
        method: o.method,
        segments: o.path.split("/"),
        limiter,
      });
    } else {
      exact.set(`${o.method} ${o.path}`, limiter);
    }
  }
  const matchTemplate = (method: string, path: string) => {
    const parts = path.split("/");
    return templated.find(
      (t) =>
        t.method === method &&
        t.segments.length === parts.length &&
        t.segments.every((seg, i) =>
          seg.startsWith(":") ? parts[i] !== "" : seg === parts[i],
        ),
    )?.limiter;
  };

  return (c, next) => {
    const limiter =
      exact.get(`${c.req.method} ${c.req.path}`) ??
      matchTemplate(c.req.method, c.req.path) ??
      fallback;
    return limiter(c, next);
  };
}
