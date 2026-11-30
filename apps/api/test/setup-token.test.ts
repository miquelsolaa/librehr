import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  deriveSetupToken,
  resolveSetupToken,
  setupTokenMatches,
} from "../src/lib/setup-token.js";
import { loadEnv } from "../src/env.js";

const SECRET_A = "setup-token-test-secret-a-0123456789abcdef";
const SECRET_B = "setup-token-test-secret-b-0123456789abcdef";
const OVERRIDE = "operator-chosen-setup-token-0123456789";

// ORG-001: the first-run wizard needs the operator's setup token.
describe("setup token (ORG-001)", () => {
  it("is deterministic per secret and differs across secrets", () => {
    const a = deriveSetupToken(SECRET_A);
    expect(a).toBe(deriveSetupToken(SECRET_A));
    expect(a).not.toBe(deriveSetupToken(SECRET_B));
    expect(a).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // Not the secret itself, nor a prefix of it.
    expect(SECRET_A).not.toContain(a);
  });

  it("prefers the operator's override", () => {
    expect(
      resolveSetupToken({ setupToken: OVERRIDE, sessionSecret: SECRET_A }),
    ).toBe(OVERRIDE);
    expect(resolveSetupToken({ sessionSecret: SECRET_A })).toBe(
      deriveSetupToken(SECRET_A),
    );
  });

  it("stays closed without a usable secret", () => {
    expect(resolveSetupToken({})).toBeNull();
    expect(resolveSetupToken({ sessionSecret: "too-short" })).toBeNull();
  });

  it("matches only the exact token", () => {
    const token = deriveSetupToken(SECRET_A);
    expect(setupTokenMatches(token, token)).toBe(true);
    expect(setupTokenMatches(`${token}x`, token)).toBe(false);
    expect(setupTokenMatches(token.slice(0, -1), token)).toBe(false);
    expect(setupTokenMatches(deriveSetupToken(SECRET_B), token)).toBe(false);
    expect(setupTokenMatches("", token)).toBe(false);
    expect(setupTokenMatches(undefined, token)).toBe(false);
    expect(setupTokenMatches(null, token)).toBe(false);
    // A closed wizard accepts nothing, not even an empty header.
    expect(setupTokenMatches("", null)).toBe(false);
    expect(setupTokenMatches(token, null)).toBe(false);
  });
});

describe("SETUP_TOKEN configuration (ORG-001)", () => {
  it("is optional", () => {
    expect(loadEnv({ NODE_ENV: "development" }).SETUP_TOKEN).toBeUndefined();
    expect(
      loadEnv({ NODE_ENV: "development", SETUP_TOKEN: "" }).SETUP_TOKEN,
    ).toBeUndefined();
  });

  it("refuses a short override without echoing it", () => {
    const short = "short-setup-token";
    let message = "";
    try {
      loadEnv({ NODE_ENV: "development", SETUP_TOKEN: short });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain("SETUP_TOKEN");
    expect(message).not.toContain(short);
  });

  it("reads SETUP_TOKEN_FILE", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "librehr-setup-token-"));
    try {
      const file = path.join(dir, "setup_token");
      fs.writeFileSync(file, `${OVERRIDE}\n`, { mode: 0o600 });
      expect(
        loadEnv({ NODE_ENV: "development", SETUP_TOKEN_FILE: file })
          .SETUP_TOKEN,
      ).toBe(OVERRIDE);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
