import type { Context, MiddlewareHandler } from "hono";
import { every } from "hono/combine";
import type { AuthUser } from "@librehr/contracts";
import { createRateLimiter } from "../middleware/rate-limit.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";

type Limit = { windowMs: number; max: number };

export interface InvitationRateLimits {
  /** Invitations (and so emails) one user can create: 30 per hour. */
  create: Limit;
  /** Token lookups per client address: 30 per minute. */
  lookup: Limit;
  /** Acceptances per client address: 10 per minute. */
  accept: Limit;
  /** Acceptances per invitation token, from any address: 5 per 15 minutes. */
  acceptToken: Limit;
  /** Resends per admin: 30 per hour (AUTH-005). */
  resendUser: Limit;
  /** Resends per invitation, whoever sends them: 5 per hour (AUTH-005). */
  resend: Limit;
}

const minute = 60_000;

/** Operational defaults (AUTH-001, AUTH-005); tests override them. */
export const DEFAULT_INVITATION_RATE_LIMITS: InvitationRateLimits = {
  create: { windowMs: 60 * minute, max: 30 },
  lookup: { windowMs: minute, max: 30 },
  accept: { windowMs: minute, max: 10 },
  acceptToken: { windowMs: 15 * minute, max: 5 },
  resendUser: { windowMs: 60 * minute, max: 30 },
  resend: { windowMs: 60 * minute, max: 5 },
};

/** The `token` field of a JSON body, or null; the route validates the body. */
async function bodyToken(c: Context): Promise<string | null> {
  try {
    const body: unknown = await c.req.json();
    if (body && typeof body === "object" && "token" in body) {
      const { token } = body as { token: unknown };
      return typeof token === "string" ? token : null;
    }
  } catch {
    // Malformed bodies are rejected by the route itself.
  }
  return null;
}

/**
 * Rate limiters of the invitation routes. Create runs after requireAuth;
 * lookup and accept need no session.
 */
export function createInvitationRateLimiters(
  store: RateLimitStore,
  options: {
    trustProxy?: number | undefined;
    limits?: Partial<InvitationRateLimits> | undefined;
  } = {},
): Record<
  "create" | "lookup" | "accept" | "resendUser" | "resend",
  MiddlewareHandler
> {
  const { trustProxy } = options;
  const limits = { ...DEFAULT_INVITATION_RATE_LIMITS, ...options.limits };
  return {
    // Each invitation sends an email: cap them per user, whatever the
    // address, so a compromised or scripted account cannot flood mailboxes.
    create: createRateLimiter({
      name: "invitations.create.user",
      store,
      ...limits.create,
      trustProxy,
      keyBy: "account",
      account: (c) =>
        ((c.get as (key: string) => unknown)("user") as AuthUser).id,
    }),
    // A resend emails the invitee again: cap it per admin, and per invitation
    // so one link cannot be re-sent in a loop by anyone.
    resendUser: createRateLimiter({
      name: "invitations.resend.user",
      store,
      ...limits.resendUser,
      trustProxy,
      keyBy: "account",
      account: (c) =>
        ((c.get as (key: string) => unknown)("user") as AuthUser).id,
    }),
    resend: createRateLimiter({
      name: "invitations.resend.invitation",
      store,
      ...limits.resend,
      trustProxy,
      keyBy: "account",
      account: (c) => `invitation:${c.req.param("id") ?? ""}`,
    }),
    // AUTH-001: every auth endpoint is rate-limited, these included.
    lookup: createRateLimiter({
      name: "invitations.lookup.ip",
      store,
      ...limits.lookup,
      trustProxy,
    }),
    // Accept checks the password of an existing account and hashes a new
    // one. Besides the per-address bucket, a per-token bucket shared by
    // every address keeps guesses against one invitation bounded when the
    // guesser rotates addresses.
    accept: every(
      createRateLimiter({
        name: "invitations.accept.ip",
        store,
        ...limits.accept,
        trustProxy,
      }),
      createRateLimiter({
        name: "invitations.accept.token",
        store,
        ...limits.acceptToken,
        trustProxy,
        keyBy: "account",
        account: bodyToken,
      }),
    ),
  };
}
