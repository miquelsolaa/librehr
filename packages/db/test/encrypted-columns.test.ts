import crypto from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { encryptEnvelope, EnvelopeError } from "../src/crypto/envelope.js";
import {
  EncryptedColumnError,
  encryptedColumnContext,
  openColumn,
  sealColumn,
  storedEnvelopeVersion,
  type EncryptedColumnRef,
} from "../src/crypto/encrypted-columns.js";

const ORG = "0c000000-0000-0000-0000-00000000000a";
const ROW = "0c000000-0000-0000-0000-000000000001";
const NATIONAL_ID: EncryptedColumnRef = {
  table: "employees",
  column: "national_id_encrypted",
  organizationId: ORG,
  rowId: ROW,
};

describe("encrypted column contexts (EMP-004)", () => {
  it("names the table, column, organization and row", () => {
    expect(encryptedColumnContext(NATIONAL_ID)).toBe(
      `employees.national_id_encrypted:${ORG}:${ROW}`,
    );
    expect(
      encryptedColumnContext({
        table: "users",
        column: "two_factor_secret",
        rowId: ROW,
      }),
    ).toBe(`users.two_factor_secret:${ROW}`);
  });

  it("round-trips and refuses another column, row or organization", () => {
    const stored = sealColumn("12345678Z", NATIONAL_ID);
    expect(storedEnvelopeVersion(stored)).toBe(2);
    expect(openColumn(stored, NATIONAL_ID)).toBe("12345678Z");
    for (const moved of [
      { ...NATIONAL_ID, column: "iban_encrypted" as const },
      { ...NATIONAL_ID, rowId: crypto.randomUUID() },
      { ...NATIONAL_ID, organizationId: crypto.randomUUID() },
    ]) {
      let caught: unknown;
      try {
        openColumn(stored, moved);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(EncryptedColumnError);
      expect(caught).toBeInstanceOf(EnvelopeError);
      expect((caught as EncryptedColumnError).code).toBe(
        "ENVELOPE_AUTH_FAILED",
      );
      expect((caught as EncryptedColumnError).message).not.toContain(ROW);
    }
  });

  it("still opens a version 1 value written before AAD", () => {
    const legacy = encryptEnvelope("ES9121000418450200051332");
    expect(storedEnvelopeVersion(legacy)).toBe(1);
    expect(openColumn(legacy, NATIONAL_ID)).toBe("ES9121000418450200051332");
  });

  it("tells plaintext apart from envelopes", () => {
    expect(storedEnvelopeVersion("legacy-plain")).toBeNull();
    expect(storedEnvelopeVersion("{not json")).toBeNull();
    expect(storedEnvelopeVersion('{"a":1}')).toBeNull();
  });
});

// Envelope v2 is only as good as its call sites: a repository that still
// calls the context-free functions writes weaker version 1 values.
describe("repositories bind every encrypted column to its row", () => {
  const dir = fileURLToPath(new URL("../src/repositories/", import.meta.url));

  it("no repository calls encryptEnvelope or decryptEnvelope", () => {
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .filter((f) =>
        /\b(encryptEnvelope|decryptEnvelope)\b/.test(
          readFileSync(`${dir}${f}`, "utf-8"),
        ),
      );
    expect(offenders).toEqual([]);
  });
});
