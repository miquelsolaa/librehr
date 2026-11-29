import crypto from "node:crypto";

// Key handling for envelope encryption: parsing and validating the instance
// keys from the environment, and the keyring (active key plus decrypt-only
// previous keys, by id) that envelope.ts encrypts and decrypts with.

const KEY_LENGTH = 32; // 256 bits
export const DEFAULT_ENVELOPE_KEY_ID = "v1";

/** An instance key as configured: an id and the raw environment value. */
export interface EnvelopeKeyInput {
  id: string;
  key: string;
}

export interface EnvelopeKeyConfig {
  /** Encrypts new values; also decrypts values written under its id. */
  active: EnvelopeKeyInput;
  /** Decrypt-only keys kept after a rotation until every value is rewrapped. */
  previous?: readonly EnvelopeKeyInput[] | undefined;
  /** Production only: accept an active key that is not exactly 32 bytes. */
  allowLegacyDerivedKey?: boolean | undefined;
}

/** Key ids are labels stored in every payload: short and free of separators. */
export const ENVELOPE_KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
// Standard or URL-safe base64 of exactly 32 bytes, padding optional.
const BASE64_KEY_PATTERN = /^[A-Za-z0-9+/_-]{43}=?$/;

const DEV_MASTER_KEY_SEED = "dev_envelope_master_key_for_local_dev";

function isDevMasterKey(envKey: string): boolean {
  return (
    envKey === DEV_MASTER_KEY_SEED ||
    Buffer.from(envKey, "base64").toString("utf-8") === DEV_MASTER_KEY_SEED
  );
}

function isEnabledFlag(value: string | undefined): boolean {
  const v = value?.trim().toLowerCase();
  return v === "true" || v === "1";
}

/**
 * Parses a key that is base64 of exactly 32 bytes, or returns null. The bytes
 * equal what {@link deriveLegacyEnvelopeKey} gives for the same value, so data
 * written before strict parsing existed still decrypts.
 *
 * @example
 * parseEnvelopeKey(crypto.randomBytes(32).toString("base64")); // Buffer(32)
 * parseEnvelopeKey("a passphrase"); // null
 */
export function parseEnvelopeKey(value: string): Buffer | null {
  if (!BASE64_KEY_PATTERN.test(value)) return null;
  const buf = Buffer.from(value, "base64");
  return buf.length === KEY_LENGTH ? buf : null;
}

/** True when `value` is a base64 key of exactly 32 bytes. */
export function isStrictEnvelopeKey(value: string): boolean {
  return parseEnvelopeKey(value) !== null;
}

/**
 * The key derivation of releases before strict parsing: base64 or UTF-8 when
 * either gives 32 bytes, otherwise SHA-256 of the value. Kept so data written
 * under a passphrase stays readable; only decrypt-only (previous) keys, the
 * development key and an explicit production opt-in use it.
 *
 * @example
 * deriveLegacyEnvelopeKey("correct horse battery staple").length; // 32
 */
export function deriveLegacyEnvelopeKey(value: string): Buffer {
  const b64Buf = Buffer.from(value, "base64");
  if (b64Buf.length === KEY_LENGTH) return b64Buf;
  const utf8Buf = Buffer.from(value, "utf-8");
  if (utf8Buf.length === KEY_LENGTH) return utf8Buf;
  return crypto.createHash("sha256").update(value).digest();
}

/**
 * Parses `ENVELOPE_PREVIOUS_KEYS`: comma-separated `id:key` pairs. Throws on a
 * malformed list; the message never contains key material.
 *
 * @example
 * parseEnvelopePreviousKeys("v1:<base64 key>,v0:<old passphrase>");
 */
export function parseEnvelopePreviousKeys(value: string): EnvelopeKeyInput[] {
  const keys: EnvelopeKeyInput[] = [];
  for (const entry of value.split(",")) {
    const trimmed = entry.trim();
    if (trimmed === "") continue;
    const sep = trimmed.indexOf(":");
    const id = sep > 0 ? trimmed.slice(0, sep) : "";
    const key = sep > 0 ? trimmed.slice(sep + 1) : "";
    if (!ENVELOPE_KEY_ID_PATTERN.test(id) || key === "") {
      throw new Error(
        "each entry must be <key id>:<key>, with a key id of letters, digits, '.', '_' or '-'",
      );
    }
    if (keys.some((k) => k.id === id)) {
      throw new Error("key ids must be unique");
    }
    keys.push({ id, key });
  }
  return keys;
}

// Set once at process startup from the validated environment. The API resolves
// `ENVELOPE_MASTER_KEY_FILE` (Docker secrets) into its parsed env only, so the
// crypto layer must be handed the keys rather than read process.env itself.
let configuredKeys: EnvelopeKeyConfig | undefined;

/**
 * Hands the resolved keys to the crypto layer. Call once at startup with the
 * values from the validated environment. Without it (tests, scripts) the keys
 * come from `process.env`. A public development active key is ignored here so
 * development keeps deriving the same key it always has; production rejects
 * it in {@link getMasterKeyFromEnv}.
 *
 * @example
 * configureEnvelopeKeys({
 *   active: { id: env.ENVELOPE_KEY_ID, key: env.ENVELOPE_MASTER_KEY },
 *   previous: env.ENVELOPE_PREVIOUS_KEYS,
 *   allowLegacyDerivedKey: env.ENVELOPE_LEGACY_DERIVED_KEY,
 * });
 */
export function configureEnvelopeKeys(
  config: EnvelopeKeyConfig | undefined,
): void {
  configuredKeys = config;
}

export interface EnvelopeKeyring {
  activeId: string;
  active: Buffer;
  /** Every key by id, the active one included. */
  byId: Map<string, Buffer>;
}

function activeKeySource(): {
  id: string;
  raw: string | undefined;
  allowLegacy: boolean;
} {
  const configured = configuredKeys?.active;
  const raw =
    configured && !isDevMasterKey(configured.key)
      ? configured.key
      : process.env["ENVELOPE_MASTER_KEY"];
  return {
    id:
      configured?.id ??
      (process.env["ENVELOPE_KEY_ID"] || DEFAULT_ENVELOPE_KEY_ID),
    raw,
    allowLegacy:
      configuredKeys?.allowLegacyDerivedKey ??
      isEnabledFlag(process.env["ENVELOPE_LEGACY_DERIVED_KEY"]),
  };
}

/** The active instance key, validated for the current environment. */
export function getMasterKeyFromEnv(): Buffer {
  const { raw, allowLegacy } = activeKeySource();
  const production = process.env["NODE_ENV"] === "production";
  if (production && (!raw || isDevMasterKey(raw))) {
    // The dev key is public; encrypting real data with it is equivalent to plaintext.
    throw new Error(
      "ENVELOPE_MASTER_KEY is missing or uses the public development key; set a unique key in production (e.g. `openssl rand -base64 32`)",
    );
  }
  if (raw) {
    const strict = parseEnvelopeKey(raw);
    if (strict) return strict;
    if (production && !allowLegacy) {
      throw new Error(
        "ENVELOPE_MASTER_KEY must be base64 of exactly 32 bytes (`openssl rand -base64 32`); set ENVELOPE_LEGACY_DERIVED_KEY=true only to keep reading data written under an older passphrase key, then rotate",
      );
    }
    return deriveLegacyEnvelopeKey(raw);
  }
  // Standard fallback for test / dev environment (exactly 32 bytes)
  return crypto.createHash("sha256").update(DEV_MASTER_KEY_SEED).digest();
}

/** The configured keys by id, validated for the current environment. */
export function getEnvelopeKeyring(): EnvelopeKeyring {
  const activeId = activeKeySource().id;
  const active = getMasterKeyFromEnv();
  const previous = configuredKeys
    ? (configuredKeys.previous ?? [])
    : parseEnvelopePreviousKeys(process.env["ENVELOPE_PREVIOUS_KEYS"] ?? "");
  const byId = new Map<string, Buffer>();
  // Previous keys may be passphrases: they only decrypt, so the legacy
  // derivation is allowed for them in every environment.
  for (const k of previous) byId.set(k.id, deriveLegacyEnvelopeKey(k.key));
  byId.set(activeId, active);
  return { activeId, active, byId };
}
