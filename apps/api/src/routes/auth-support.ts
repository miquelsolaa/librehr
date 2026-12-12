// Small helpers shared by the auth route modules (split from auth.ts).
import { type Context } from "hono";
import { type AuthUser } from "@librehr/contracts";
import { UnauthorizedError } from "../errors/index.js";

/** A JSON body field for rate-limit keys; never throws. */
export async function bodyField(
  c: Context,
  field: string,
): Promise<string | null> {
  try {
    const body: unknown = await c.req.json();
    if (body && typeof body === "object" && field in body) {
      const value = (body as Record<string, unknown>)[field];
      return typeof value === "string" ? value : null;
    }
  } catch {
    // Malformed bodies are rejected by the route itself.
  }
  return null;
}

export function currentUser(c: Context): AuthUser {
  return (c.get as (key: string) => unknown)("user") as AuthUser;
}

export const invalidCode = () =>
  new UnauthorizedError({
    code: "INVALID_2FA_CODE",
    detail: "Invalid two-factor authentication code",
  });
