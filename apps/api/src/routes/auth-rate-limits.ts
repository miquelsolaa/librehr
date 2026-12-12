// Brute-force limiters of the auth endpoints (AUTH-001), split from auth.ts.
import { createRateLimiter } from "../middleware/rate-limit.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import {
  challengeSecret,
  verifyChallengeToken,
} from "../lib/two-factor-challenge.js";

import { bodyField, currentUser } from "./auth-support.js";
export const minute = 60 * 1000;

export function createAuthRateLimiters(
  store: RateLimitStore,
  trustProxy: number,
  signingSecret: ReturnType<typeof challengeSecret>,
) {
  // Brute-force limits (AUTH-001). Each endpoint has a per-IP bucket and a
  // tighter per IP+account bucket, so one account cannot be hammered from an
  // IP and one IP cannot spray many accounts beyond the IP budget.
  const perIp = (name: string) =>
    createRateLimiter({ name, store, windowMs: minute, max: 30, trustProxy });
  const signInIpLimit = perIp("auth.sign-in.ip");
  const verifyIpLimit = perIp("auth.2fa-verify.ip");
  const signInLimit = createRateLimiter({
    name: "auth.sign-in.account",
    store,
    windowMs: minute,
    max: 10,
    trustProxy,
    account: (c) => bodyField(c, "email"),
    // SEC-1: the account budget applies across every IP, so rotating IPs
    // cannot multiply guesses against one email address.
    keyBy: "account",
  });
  const verifyLimit = createRateLimiter({
    name: "auth.2fa-verify.account",
    store,
    windowMs: minute,
    max: 10,
    trustProxy,
    account: async (c) => {
      const token = await bodyField(c, "challengeToken");
      return token
        ? (verifyChallengeToken(token, signingSecret)?.userId ?? null)
        : null;
    },
  });
  const sessionUserLimit = createRateLimiter({
    name: "auth.2fa-manage.user",
    store,
    windowMs: minute,
    max: 10,
    trustProxy,
    account: (c) => currentUser(c).id,
  });
  return {
    perIp,
    signInIpLimit,
    verifyIpLimit,
    signInLimit,
    verifyLimit,
    sessionUserLimit,
  };
}

export type AuthRateLimiters = ReturnType<typeof createAuthRateLimiters>;
