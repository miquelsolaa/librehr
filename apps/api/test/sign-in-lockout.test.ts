import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { createApp } from "../src/app.js";
import type { AuthPort } from "../src/ports/auth.js";
import { memoryRateLimitStore } from "./support/rate-limit.js";

// SEC-1: a guesser that rotates IP addresses must not get unlimited password
// attempts against one account. The stub port records each credential check,
// so the test can prove a locked account never reaches verification.
const EMAIL = "victim@librehr.local";
const CORRECT = "Correct-Password-1!";

function stubAuthPort() {
  const checks: string[] = [];
  const port = {
    async verifyCredentials(email: string, password: string) {
      checks.push(email);
      if (email === EMAIL && password === CORRECT) {
        return {
          id: "00000000-0000-0000-0000-000000000009",
          email,
          name: "Victim",
          role: "admin",
          organizationId: "10000000-0000-0000-0000-000000000009",
        };
      }
      return null;
    },
  } as unknown as AuthPort;
  return { port, checks };
}

describe("password sign-in lockout (SEC-1)", () => {
  it("refuses the correct password once an account has too many failures, whatever the IP", async () => {
    const { port, checks } = stubAuthPort();
    const app = createApp({
      // The sign-in path needs no database when it is refused early; the
      // rate-limit store is in memory.
      sql: (async () => []) as unknown as Sql,
      rateLimitStore: memoryRateLimitStore(),
      authPort: port,
    });
    const attempt = (password: string, ip: string) =>
      app.request("/v1/auth/sign-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": ip,
        },
        body: JSON.stringify({ email: EMAIL, password }),
      });

    // Ten wrong guesses, each from a different address.
    for (let i = 0; i < 10; i++) {
      const res = await attempt("wrong-guess-" + i, `203.0.113.${i + 1}`);
      expect(res.status).toBe(401);
    }
    const checksBefore = checks.length;

    // The correct password from a fresh address is refused before any
    // credential check: the lock is per account, not per IP.
    const locked = await attempt(CORRECT, "198.51.100.77");
    expect(locked.status).toBe(429);
    expect(locked.headers.get("Retry-After")).not.toBeNull();
    expect(locked.headers.get("set-cookie")).toBeNull();
    expect(checks.length).toBe(checksBefore);
  });
});
