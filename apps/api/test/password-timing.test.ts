import type { Sql } from "postgres";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Finding 12 (AUTH-001): an unknown email, or an account without a local
// password, must cost the same scrypt as a wrong password, or the response
// time tells an attacker which addresses have accounts.
const calls = vi.hoisted(() => ({ scrypt: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  const scrypt = (...args: Parameters<typeof actual.scrypt>) => {
    calls.scrypt += 1;
    return (actual.scrypt as (...a: unknown[]) => void)(...args);
  };
  return { ...actual, default: { ...actual, scrypt }, scrypt };
});

const { hashPassword, verifyPassword } = await import("../src/lib/password.js");
const { BetterAuthAdapter } = await import("../src/adapters/better-auth.js");

describe("password verification timing", () => {
  beforeEach(() => {
    calls.scrypt = 0;
  });

  it("runs one scrypt for a stored hash", async () => {
    const stored = await hashPassword("correct horse");
    calls.scrypt = 0;
    expect(await verifyPassword("wrong password", stored)).toBe(false);
    expect(calls.scrypt).toBe(1);
  });

  it("runs one scrypt when there is no stored hash, and still refuses", async () => {
    expect(await verifyPassword("any password", null)).toBe(false);
    expect(calls.scrypt).toBe(1);
  });

  it("runs one scrypt for a malformed stored hash, and still refuses", async () => {
    expect(await verifyPassword("any password", "plaintext")).toBe(false);
    expect(calls.scrypt).toBe(1);
  });

  it("spends a scrypt on sign-in with an unknown email", async () => {
    const sql = (async () => []) as unknown as Sql;
    const adapter = new BetterAuthAdapter(sql);
    expect(
      await adapter.verifyCredentials("nobody@example.test", "password123"),
    ).toBeNull();
    expect(calls.scrypt).toBe(1);
  });
});
