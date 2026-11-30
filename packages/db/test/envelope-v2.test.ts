import { describe, it, expect, afterEach, vi } from "vitest";
import crypto from "node:crypto";
import fc from "fast-check";
import {
  configureEnvelopeKeys,
  decryptEnvelope,
  deriveLegacyEnvelopeKey,
  encryptEnvelope,
  EnvelopeError,
  getMasterKeyFromEnv,
  isStrictEnvelopeKey,
  openEnvelope,
  parseEnvelopeKey,
  parseEnvelopePreviousKeys,
  sealEnvelope,
} from "../src/crypto/envelope.js";

const b64 = (buf: Buffer) => buf.toString("base64");
const CTX_A = "employees.national_id:org-a:emp-1";
const CTX_B = "employees.national_id:org-a:emp-2";

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof EnvelopeError ? err.code : "other";
  }
  return undefined;
}

afterEach(() => {
  configureEnvelopeKeys(undefined);
  vi.unstubAllEnvs();
});

describe("envelope v2 with AAD (EMP-004)", () => {
  const key = crypto.randomBytes(32);

  it("round-trips under the same context", () => {
    const stored = sealEnvelope("12345678Z", CTX_A, { key, keyId: "k1" });
    expect(stored).not.toContain("12345678Z");
    expect(JSON.parse(stored)).toMatchObject({ v: 2, keyId: "k1" });
    expect(openEnvelope(stored, CTX_A, { key })).toBe("12345678Z");
  });

  it("refuses a ciphertext moved to another row or column", () => {
    const stored = sealEnvelope("12345678Z", CTX_A, { key });
    expect(codeOf(() => openEnvelope(stored, CTX_B, { key }))).toBe(
      "ENVELOPE_AUTH_FAILED",
    );
    expect(
      codeOf(() => openEnvelope(stored, "employees.iban:org-a:emp-1", { key })),
    ).toBe("ENVELOPE_AUTH_FAILED");
  });

  it("refuses a relabelled key id, because the id is part of the AAD", () => {
    configureEnvelopeKeys({
      active: { id: "k2", key: b64(key) },
      previous: [{ id: "k1", key: b64(key) }],
    });
    const stored = JSON.parse(sealEnvelope("x", CTX_A)) as { keyId: string };
    expect(stored.keyId).toBe("k2");
    const relabelled = JSON.stringify({ ...stored, keyId: "k1" });
    expect(codeOf(() => openEnvelope(relabelled, CTX_A))).toBe(
      "ENVELOPE_AUTH_FAILED",
    );
  });

  it("requires a context to seal and to open a v2 value", () => {
    expect(codeOf(() => sealEnvelope("x", " ", { key }))).toBe(
      "ENVELOPE_CONTEXT_REQUIRED",
    );
    const stored = sealEnvelope("x", CTX_A, { key });
    expect(codeOf(() => openEnvelope(stored, "", { key }))).toBe(
      "ENVELOPE_CONTEXT_REQUIRED",
    );
    // The context-free legacy reader never opens a v2 value.
    expect(codeOf(() => decryptEnvelope(stored, key))).toBe(
      "ENVELOPE_CONTEXT_REQUIRED",
    );
  });

  it("rejects malformed payloads with a typed error", () => {
    expect(codeOf(() => openEnvelope("not json", CTX_A, { key }))).toBe(
      "ENVELOPE_MALFORMED",
    );
    expect(codeOf(() => openEnvelope('{"v":3}', CTX_A, { key }))).toBe(
      "ENVELOPE_MALFORMED",
    );
  });

  it("never puts the context or the plaintext in the error message", () => {
    const stored = sealEnvelope("ES9121000418450200051332", CTX_A, { key });
    try {
      openEnvelope(stored, CTX_B, { key });
      expect.unreachable();
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).not.toContain("emp-2");
      expect(msg).not.toContain("ES91");
    }
  });

  it("decrypt(encrypt(x, ctx), ctx) === x for any value and context", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.string({ minLength: 1 }).filter((s) => s.trim() !== ""),
        (plaintext, context) =>
          openEnvelope(sealEnvelope(plaintext, context, { key }), context, {
            key,
          }) === plaintext,
      ),
      { numRuns: 50 },
    );
  });
});

describe("keyring and rotation (EMP-004)", () => {
  const oldKey = crypto.randomBytes(32);
  const newKey = crypto.randomBytes(32);

  it("decrypts values of the previous key after a rotation", () => {
    configureEnvelopeKeys({ active: { id: "v1", key: b64(oldKey) } });
    const v2 = sealEnvelope("dni", CTX_A);
    const v1 = encryptEnvelope("iban");

    configureEnvelopeKeys({
      active: { id: "v2", key: b64(newKey) },
      previous: [{ id: "v1", key: b64(oldKey) }],
    });
    expect(openEnvelope(v2, CTX_A)).toBe("dni");
    expect(decryptEnvelope(v1)).toBe("iban");
    // New values go under the active key and id.
    const fresh = JSON.parse(sealEnvelope("new", CTX_A)) as { keyId: string };
    expect(fresh.keyId).toBe("v2");
  });

  it("throws on a v2 value whose key id is not configured", () => {
    configureEnvelopeKeys({ active: { id: "v1", key: b64(oldKey) } });
    const stored = sealEnvelope("dni", CTX_A);
    configureEnvelopeKeys({ active: { id: "v2", key: b64(newKey) } });
    expect(codeOf(() => openEnvelope(stored, CTX_A))).toBe(
      "ENVELOPE_KEY_UNKNOWN",
    );
  });

  it("still reads a v1 payload whose 'v1' label never named the real key", () => {
    // Releases before keyrings wrote keyId "v1" whatever key was active.
    const legacy = encryptEnvelope("12345678Z", oldKey, "v1");
    configureEnvelopeKeys({
      active: { id: "2027", key: b64(newKey) },
      previous: [{ id: "2026", key: b64(oldKey) }],
    });
    expect(openEnvelope(legacy, CTX_A)).toBe("12345678Z");
    expect(decryptEnvelope(legacy)).toBe("12345678Z");
  });

  it("reads data written under a passphrase key through a previous legacy key", () => {
    // Older releases stretched a non-32-byte key with SHA-256.
    const passphrase = "an old passphrase that is not 32 bytes";
    const stretched = crypto.createHash("sha256").update(passphrase).digest();
    const legacy = encryptEnvelope("ES9121000418450200051332", stretched);
    configureEnvelopeKeys({
      active: { id: "v2", key: b64(newKey) },
      previous: [{ id: "v1", key: passphrase }],
    });
    expect(decryptEnvelope(legacy)).toBe("ES9121000418450200051332");
  });

  it("parses ENVELOPE_PREVIOUS_KEYS without echoing key material", () => {
    expect(
      parseEnvelopePreviousKeys(` v1:${b64(oldKey)} , v0:pass:with:colons`),
    ).toEqual([
      { id: "v1", key: b64(oldKey) },
      { id: "v0", key: "pass:with:colons" },
    ]);
    expect(parseEnvelopePreviousKeys("")).toEqual([]);
    for (const bad of ["nokey", ":abc", "v 1:abc", "v1:a,v1:b"]) {
      let msg = "";
      try {
        parseEnvelopePreviousKeys(bad);
      } catch (err) {
        msg = (err as Error).message;
      }
      expect(msg).not.toBe("");
      expect(msg).not.toContain("abc");
    }
  });
});

describe("strict key validation (EMP-004, D9)", () => {
  it("accepts only base64 of exactly 32 bytes", () => {
    expect(parseEnvelopeKey(b64(crypto.randomBytes(32)))).toHaveLength(32);
    expect(isStrictEnvelopeKey(b64(crypto.randomBytes(31)))).toBe(false);
    expect(isStrictEnvelopeKey(b64(crypto.randomBytes(33)))).toBe(false);
    expect(isStrictEnvelopeKey("a passphrase")).toBe(false);
    // 32 UTF-8 characters are not a 32-byte base64 key.
    expect(isStrictEnvelopeKey("x".repeat(32))).toBe(false);
  });

  it("derives the same bytes as before for every strict key", () => {
    const raw = b64(crypto.randomBytes(32));
    expect(parseEnvelopeKey(raw)?.equals(deriveLegacyEnvelopeKey(raw))).toBe(
      true,
    );
  });

  it("refuses a 31- or 33-byte key in production without the opt-in", () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const len of [31, 33]) {
      configureEnvelopeKeys({
        active: { id: "v1", key: b64(crypto.randomBytes(len)) },
      });
      expect(() => getMasterKeyFromEnv()).toThrow(/exactly 32 bytes/);
    }
  });

  it("keeps the legacy derivation in production only with the opt-in", () => {
    vi.stubEnv("NODE_ENV", "production");
    const passphrase = "an existing production passphrase";
    configureEnvelopeKeys({
      active: { id: "v1", key: passphrase },
      allowLegacyDerivedKey: true,
    });
    expect(
      getMasterKeyFromEnv().equals(
        crypto.createHash("sha256").update(passphrase).digest(),
      ),
    ).toBe(true);
  });

  it("still derives the public dev key outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv(
      "ENVELOPE_MASTER_KEY",
      "ZGV2X2VudmVsb3BlX21hc3Rlcl9rZXlfZm9yX2xvY2FsX2Rldg==",
    );
    expect(
      getMasterKeyFromEnv().equals(
        deriveLegacyEnvelopeKey(
          "ZGV2X2VudmVsb3BlX21hc3Rlcl9rZXlfZm9yX2xvY2FsX2Rldg==",
        ),
      ),
    ).toBe(true);
  });
});
