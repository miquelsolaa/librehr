import crypto from "node:crypto";
import {
  DEFAULT_ENVELOPE_KEY_ID,
  getEnvelopeKeyring,
  type EnvelopeKeyring,
} from "./envelope-keys.js";

export * from "./envelope-keys.js";

/**
 * A stored envelope: one random data key (DEK) per value, wrapped by an
 * instance key that `keyId` names. Version 1 payloads have no `v` field and no
 * associated data; version 2 binds both the DEK wrap and the data cipher to a
 * caller-supplied context (AAD), so a value copied to another row or column no
 * longer decrypts.
 */
export interface EnvelopeEncrypted {
  v?: 2;
  keyId: string;
  encryptedDek: string; // base64
  dekIv: string; // base64
  dekTag: string; // base64
  ciphertext: string; // base64
  iv: string; // base64
  tag: string; // base64
}

export type EnvelopeErrorCode =
  | "ENVELOPE_MALFORMED"
  | "ENVELOPE_KEY_UNKNOWN"
  | "ENVELOPE_CONTEXT_REQUIRED"
  | "ENVELOPE_AUTH_FAILED";

/**
 * A value could not be decrypted. The message never carries the payload, the
 * key or the context, so it is safe to log; callers map it to a generic 500.
 */
export class EnvelopeError extends Error {
  readonly code: EnvelopeErrorCode;

  constructor(code: EnvelopeErrorCode, message: string) {
    super(message);
    this.name = "EnvelopeError";
    this.code = code;
  }
}

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // Standard 96-bit IV for GCM
const KEY_LENGTH = 32; // 256 bits
const AUTH_FAILED_MESSAGE =
  "Envelope authentication failed (wrong key, context or tampered value)";

function assertKey(key: Buffer): void {
  if (key.length !== KEY_LENGTH) {
    throw new Error(`Master key must be exactly ${KEY_LENGTH} bytes`);
  }
}

function aadFor(keyId: string, context: string): Buffer {
  return Buffer.from(`librehr-envelope:v2:${keyId}:${context}`, "utf-8");
}

function assertContext(context: string): void {
  if (context.trim() === "") {
    throw new EnvelopeError(
      "ENVELOPE_CONTEXT_REQUIRED",
      "An envelope context is required",
    );
  }
}

function seal(
  plaintext: string,
  key: Buffer,
  keyId: string,
  aad: Buffer | null,
): EnvelopeEncrypted {
  assertKey(key);
  const dek = crypto.randomBytes(KEY_LENGTH);

  const dataIv = crypto.randomBytes(IV_LENGTH);
  const dataCipher = crypto.createCipheriv(ALGORITHM, dek, dataIv);
  if (aad) dataCipher.setAAD(aad);
  const ciphertext = Buffer.concat([
    dataCipher.update(plaintext, "utf-8"),
    dataCipher.final(),
  ]);

  const dekIv = crypto.randomBytes(IV_LENGTH);
  const dekCipher = crypto.createCipheriv(ALGORITHM, key, dekIv);
  if (aad) dekCipher.setAAD(aad);
  const encryptedDek = Buffer.concat([
    dekCipher.update(dek),
    dekCipher.final(),
  ]);

  return {
    ...(aad ? { v: 2 as const } : {}),
    keyId,
    encryptedDek: encryptedDek.toString("base64"),
    dekIv: dekIv.toString("base64"),
    dekTag: dekCipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    iv: dataIv.toString("base64"),
    tag: dataCipher.getAuthTag().toString("base64"),
  };
}

function open(
  payload: EnvelopeEncrypted,
  key: Buffer,
  aad: Buffer | null,
): string {
  assertKey(key);
  try {
    const dekDecipher = crypto.createDecipheriv(
      ALGORITHM,
      key,
      Buffer.from(payload.dekIv, "base64"),
    );
    if (aad) dekDecipher.setAAD(aad);
    dekDecipher.setAuthTag(Buffer.from(payload.dekTag, "base64"));
    const dek = Buffer.concat([
      dekDecipher.update(Buffer.from(payload.encryptedDek, "base64")),
      dekDecipher.final(),
    ]);

    const dataDecipher = crypto.createDecipheriv(
      ALGORITHM,
      dek,
      Buffer.from(payload.iv, "base64"),
    );
    if (aad) dataDecipher.setAAD(aad);
    dataDecipher.setAuthTag(Buffer.from(payload.tag, "base64"));
    return Buffer.concat([
      dataDecipher.update(Buffer.from(payload.ciphertext, "base64")),
      dataDecipher.final(),
    ]).toString("utf-8");
  } catch {
    throw new EnvelopeError("ENVELOPE_AUTH_FAILED", AUTH_FAILED_MESSAGE);
  }
}

const PAYLOAD_FIELDS = [
  "keyId",
  "encryptedDek",
  "dekIv",
  "dekTag",
  "ciphertext",
  "iv",
  "tag",
] as const;

function parsePayload(encryptedPayload: string): EnvelopeEncrypted {
  let parsed: unknown;
  try {
    parsed = JSON.parse(encryptedPayload);
  } catch {
    parsed = null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new EnvelopeError("ENVELOPE_MALFORMED", "Malformed envelope");
  }
  const record = parsed as Record<string, unknown>;
  const version = record["v"];
  if (
    (version !== undefined && version !== 2) ||
    PAYLOAD_FIELDS.some((f) => typeof record[f] !== "string")
  ) {
    throw new EnvelopeError("ENVELOPE_MALFORMED", "Malformed envelope");
  }
  return record as unknown as EnvelopeEncrypted;
}

// A v1 payload always said keyId "v1" whatever key wrote it, so its label is
// only a hint: try that key first, then the rest of the ring. GCM
// authentication makes a wrong key fail cleanly instead of returning garbage.
function openV1(payload: EnvelopeEncrypted, ring: EnvelopeKeyring): string {
  const hinted = ring.byId.get(payload.keyId);
  const candidates = [
    ...(hinted ? [hinted] : []),
    ring.active,
    ...ring.byId.values(),
  ].filter((k, i, all) => all.indexOf(k) === i);
  for (const key of candidates) {
    try {
      return open(payload, key, null);
    } catch {
      // try the next key
    }
  }
  throw new EnvelopeError("ENVELOPE_AUTH_FAILED", AUTH_FAILED_MESSAGE);
}

export interface SealOptions {
  /** Explicit key instead of the configured keyring (tests, rewrap). */
  key?: Buffer | undefined;
  keyId?: string | undefined;
}

/**
 * Encrypts a value as a version 2 envelope bound to `context` (AAD) under the
 * active key. Use a context that names the column and its row, so the value
 * cannot be moved elsewhere.
 *
 * @example
 * const stored = sealEnvelope(iban, `employees.iban:${orgId}:${employeeId}`);
 * openEnvelope(stored, `employees.iban:${orgId}:${employeeId}`); // iban
 */
export function sealEnvelope(
  plaintext: string,
  context: string,
  options: SealOptions = {},
): string {
  assertContext(context);
  let key = options.key;
  let keyId = options.keyId ?? DEFAULT_ENVELOPE_KEY_ID;
  if (!key) {
    const ring = getEnvelopeKeyring();
    key = ring.active;
    keyId = ring.activeId;
  }
  return JSON.stringify(seal(plaintext, key, keyId, aadFor(keyId, context)));
}

/**
 * Decrypts a version 1 or version 2 envelope. A version 2 envelope needs the
 * same context it was sealed with and a key whose id it names; anything else
 * throws an {@link EnvelopeError}. A version 1 envelope ignores the context.
 *
 * @example
 * openEnvelope(row.iban_encrypted, `employees.iban:${orgId}:${employeeId}`);
 */
export function openEnvelope(
  encryptedPayload: string,
  context: string,
  options: { key?: Buffer | undefined } = {},
): string {
  const payload = parsePayload(encryptedPayload);
  if (payload.v !== 2) {
    return options.key
      ? open(payload, options.key, null)
      : openV1(payload, getEnvelopeKeyring());
  }
  assertContext(context);
  const key = options.key ?? getEnvelopeKeyring().byId.get(payload.keyId);
  if (!key) {
    throw new EnvelopeError(
      "ENVELOPE_KEY_UNKNOWN",
      "Envelope names a key id that is not configured",
    );
  }
  return open(payload, key, aadFor(payload.keyId, context));
}

/**
 * Encrypts a value as a version 1 envelope (no AAD) under the active key.
 *
 * @deprecated Use {@link sealEnvelope} with a row context.
 */
export function encryptEnvelope(
  plaintext: string,
  masterKey?: Buffer,
  keyId?: string,
): string {
  if (masterKey) {
    return JSON.stringify(
      seal(plaintext, masterKey, keyId ?? DEFAULT_ENVELOPE_KEY_ID, null),
    );
  }
  const ring = getEnvelopeKeyring();
  return JSON.stringify(
    seal(plaintext, ring.active, keyId ?? ring.activeId, null),
  );
}

/**
 * Decrypts a version 1 envelope. A version 2 envelope needs its context, so it
 * throws `ENVELOPE_CONTEXT_REQUIRED` here; use {@link openEnvelope}.
 *
 * @deprecated Use {@link openEnvelope} with a row context.
 */
export function decryptEnvelope(
  encryptedPayload: string,
  masterKey?: Buffer,
): string {
  const payload = parsePayload(encryptedPayload);
  if (payload.v === 2) {
    throw new EnvelopeError(
      "ENVELOPE_CONTEXT_REQUIRED",
      "An envelope context is required",
    );
  }
  return masterKey
    ? open(payload, masterKey, null)
    : openV1(payload, getEnvelopeKeyring());
}
