import type { ErrorHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { createProblemDetails, type ProblemDetails } from "@librehr/contracts";
import { EncryptedColumnError } from "@librehr/db";
import { AppError } from "../errors/index.js";
import { logPath } from "../lib/log-path.js";
import { logger } from "./logger.js";

function problemResponse(problem: ProblemDetails) {
  return new Response(JSON.stringify(problem), {
    status: problem.status,
    headers: { "Content-Type": "application/problem+json" },
  });
}

const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Safety net for request bodies that are not valid JSON. Routes should use
 * parseJsonBody, but a bare c.req.json() throws a SyntaxError and Hono's
 * validator throws an HTTPException; neither is a server fault. A SyntaxError
 * on a body-less method did not come from the request, so it stays a 500.
 */
function isMalformedBody(err: Error, method: string): boolean {
  if (err instanceof HTTPException) {
    return err.status === 400 && err.message.startsWith("Malformed JSON");
  }
  return err instanceof SyntaxError && BODY_METHODS.has(method);
}

export const errorHandler: ErrorHandler = (err, c) => {
  const traceId = (c.get("requestId") as string | undefined) || undefined;

  // 1. Expected, typed application errors: every field is safe to expose.
  if (err instanceof AppError) {
    return problemResponse({
      ...err.extensions,
      ...createProblemDetails({
        status: err.status,
        title: err.title,
        detail: err.detail,
        code: err.code,
        traceId: err.includeRequestContext ? traceId : undefined,
        instance: err.includeRequestContext ? logPath(c) : undefined,
        errors: err.errors,
      }),
      type: err.type,
    });
  }

  // 2. Zod Validation Error (HTTP 400)
  if (err instanceof ZodError) {
    const errors = err.issues.map((e) => ({
      field: e.path.join("."),
      message: e.message,
    }));

    return problemResponse(
      createProblemDetails({
        status: 400,
        title: "Bad Request",
        detail: "Request validation failed",
        code: "VALIDATION_ERROR",
        traceId,
        instance: logPath(c),
        errors,
      }),
    );
  }

  // 3. Malformed JSON body (HTTP 400). The parser message echoes the
  // payload, so the response carries a fixed detail only.
  if (isMalformedBody(err, c.req.method)) {
    return problemResponse(
      createProblemDetails({
        status: 400,
        title: "Bad Request",
        detail: "Request body must be valid JSON",
        code: "MALFORMED_JSON",
        traceId,
        instance: logPath(c),
      }),
    );
  }

  // 4. A stored value that does not decrypt (EMP-004, decision D8): moved to
  // another row, tampered with, or under a key that is not configured. The
  // client gets the generic 500; the log names where, never the value.
  if (err instanceof EncryptedColumnError) {
    logger.warn({
      requestId: traceId,
      method: c.req.method,
      path: logPath(c),
      errorName: err.name,
      errorCode: err.code,
      table: err.table,
      column: err.column,
      rowId: err.rowId,
    });
    return problemResponse(internalError(traceId, logPath(c)));
  }

  // 5. Default Internal Server Error (HTTP 500)
  // Never leak stack traces or internal messages to clients. The log keeps
  // only the error class and driver code: messages may embed PII from SQL
  // parameters or constraint details.
  const code: unknown = "code" in err ? err.code : undefined;
  logger.error({
    requestId: traceId,
    method: c.req.method,
    path: logPath(c),
    errorName: err.name,
    errorCode: typeof code === "string" ? code : undefined,
  });

  return problemResponse(internalError(traceId, logPath(c)));
};

function internalError(
  traceId: string | undefined,
  instance: string,
): ProblemDetails {
  return createProblemDetails({
    status: 500,
    title: "Internal Server Error",
    detail: "An unexpected internal server error occurred",
    code: "INTERNAL_ERROR",
    traceId,
    instance,
  });
}
