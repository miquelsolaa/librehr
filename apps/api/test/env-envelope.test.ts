import crypto from "node:crypto";
import { describe, it, expect } from "vitest";
import { loadEnv } from "../src/env.js";

// Values are generated for the test only; they are not dev defaults.
const strongProdEnv = {
  NODE_ENV: "production",
  MALWARE_SCAN_UNSCANNED_ACK: "true",
  DATABASE_URL: "postgres://librehr_app:Zq8vT2mN4rK7pL1x@db:5432/librehr",
  DATABASE_MIGRATION_URL:
    "postgres://librehr_owner:Hc3wY9bF6jD2sQ5u@db:5432/librehr",
  BETTER_AUTH_SECRET: "prod-auth-secret-7f3a9c1e5b2d8f4a6c0e9b7d",
  BETTER_AUTH_URL: "https://api.example.test",
  APP_URL: "https://hr.example.test",
  ENVELOPE_MASTER_KEY: "q3nJ0m5r8VtZ2yB6cF9hK1pW4sX7uA0dE3gH6jL9nQ8=",
  SESSION_SECRET: "prod-session-secret-4e8b2a6f0c9d3e7a1b5f",
  TIME_CHAIN_KEY: "prod-time-chain-key-9d1c5f3a7e2b6d0c4a8f",
  WEBHOOK_SECRET_KEY: "Wm9xNVJ0Y0Z3a0h5UDJ2TjhzTDFkRzR6QjdtSzBqWDM=",
};

// A passphrase-style key: long enough for the 32-character rule, but not
// base64 of 32 bytes. Such keys are refused everywhere (no derivation).
const PASSPHRASE_KEY = "an-older-production-passphrase-key-0123";

function errorMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected loadEnv to throw");
}

describe("loadEnv envelope keys (EMP-004, DOC-004)", () => {
  it("defaults to key id v1 and no previous keys", () => {
    const env = loadEnv(strongProdEnv);
    expect(env.ENVELOPE_KEY_ID).toBe("v1");
    expect(env.ENVELOPE_PREVIOUS_KEYS).toEqual([]);
  });

  it("refuses a production key that is not base64 of 32 bytes, without echoing it", () => {
    for (const key of [
      PASSPHRASE_KEY,
      crypto.randomBytes(31).toString("base64") + "AAAA",
      crypto.randomBytes(33).toString("base64"),
    ]) {
      const msg = errorMessage(() =>
        loadEnv({ ...strongProdEnv, ENVELOPE_MASTER_KEY: key }),
      );
      expect(msg).toContain("ENVELOPE_MASTER_KEY");
      expect(msg).toContain("exactly 32 bytes");
      expect(msg).not.toContain(key);
    }
  });

  it("no longer reads the removed ENVELOPE_LEGACY_DERIVED_KEY opt-in", () => {
    // A former opt-in cannot re-admit a passphrase key in production.
    const msg = errorMessage(() =>
      loadEnv({
        ...strongProdEnv,
        ENVELOPE_MASTER_KEY: PASSPHRASE_KEY,
        ENVELOPE_LEGACY_DERIVED_KEY: "true",
      }),
    );
    expect(msg).toContain("ENVELOPE_MASTER_KEY");
    expect(msg).not.toContain(PASSPHRASE_KEY);
  });

  it("does not refuse a non-32-byte key at load outside production", () => {
    // The runtime refuses it instead (envelope-keys: getMasterKeyFromEnv).
    const env = loadEnv({
      NODE_ENV: "development",
      ENVELOPE_MASTER_KEY: PASSPHRASE_KEY,
    });
    expect(env.ENVELOPE_MASTER_KEY).toBe(PASSPHRASE_KEY);
  });

  it("parses ENVELOPE_KEY_ID and ENVELOPE_PREVIOUS_KEYS", () => {
    const old = crypto.randomBytes(32).toString("base64");
    const older = crypto.randomBytes(32).toString("base64");
    const env = loadEnv({
      ...strongProdEnv,
      ENVELOPE_KEY_ID: "v2",
      ENVELOPE_PREVIOUS_KEYS: `v1:${old},v0:${older}`,
    });
    expect(env.ENVELOPE_KEY_ID).toBe("v2");
    expect(env.ENVELOPE_PREVIOUS_KEYS).toEqual([
      { id: "v1", key: old },
      { id: "v0", key: older },
    ]);
  });

  it("refuses a previous key that is not base64 of 32 bytes, without echoing it", () => {
    const msg = errorMessage(() =>
      loadEnv({
        ...strongProdEnv,
        ENVELOPE_PREVIOUS_KEYS: `v0:${PASSPHRASE_KEY}`,
      }),
    );
    expect(msg).toContain("ENVELOPE_PREVIOUS_KEYS");
    expect(msg).not.toContain(PASSPHRASE_KEY);
  });

  it("rejects a malformed previous-key list without echoing it", () => {
    const msg = errorMessage(() =>
      loadEnv({
        ...strongProdEnv,
        ENVELOPE_PREVIOUS_KEYS: "secret-without-an-id",
      }),
    );
    expect(msg).toContain("ENVELOPE_PREVIOUS_KEYS");
    expect(msg).not.toContain("secret-without-an-id");
  });

  it("rejects a previous key that reuses the active key id", () => {
    const old = crypto.randomBytes(32).toString("base64");
    const msg = errorMessage(() =>
      loadEnv({
        ...strongProdEnv,
        ENVELOPE_KEY_ID: "v1",
        ENVELOPE_PREVIOUS_KEYS: `v1:${old}`,
      }),
    );
    expect(msg).toContain("ENVELOPE_PREVIOUS_KEYS");
  });

  it("rejects a key id with separators", () => {
    const msg = errorMessage(() =>
      loadEnv({ ...strongProdEnv, ENVELOPE_KEY_ID: "v:1" }),
    );
    expect(msg).toContain("ENVELOPE_KEY_ID");
  });
});
