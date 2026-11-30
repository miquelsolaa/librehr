import type { Context } from "hono";
import type { ProblemInit } from "./extension.js";

/**
 * Reads a JSON request body for a Business route. `ee/` cannot import the
 * API's `parseJsonBody`, so this mirrors its malformed-JSON branch: invalid
 * JSON becomes a 400 `MALFORMED_JSON` problem with a fixed detail (the
 * parser message echoes input), never a 500. Schema validation stays with
 * the caller.
 *
 * @example
 * const parsed = Schema.safeParse(await readJsonBody(c, context.createError));
 */
export async function readJsonBody(
  c: Context,
  createError: (init: ProblemInit) => Error,
): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw createError({
      status: 400,
      title: "Bad Request",
      code: "MALFORMED_JSON",
      detail: "Request body must be valid JSON",
    });
  }
}
