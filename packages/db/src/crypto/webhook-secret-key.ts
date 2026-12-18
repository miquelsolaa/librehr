import { parseEnvelopeKey } from "./envelope-keys.js";
import { EnvelopeError, openEnvelope, sealEnvelope } from "./envelope.js";
import {
  EncryptedColumnError,
  encryptedColumnContext,
  type EncryptedColumnRef,
} from "./encrypted-columns.js";

// Webhook signing secrets are sealed with a key of their own
// (WEBHOOK_SECRET_KEY), not the instance envelope key. The worker must open
// them to sign deliveries; with a dedicated key it never holds the key that
// opens IBANs, national ids, SSO client secrets or TOTP secrets.

/**
 * Public development key: base64 of the 32 bytes
 * `dev_webhook_secret_key_change_me`. Production refuses it.
 */
export const DEV_WEBHOOK_SECRET_KEY =
  "ZGV2X3dlYmhvb2tfc2VjcmV0X2tleV9jaGFuZ2VfbWU=";

/** Written into every sealed secret; there is one webhook key at a time. */
const WEBHOOK_KEY_ID = "webhook";

let configuredKey: string | undefined;

/**
 * Hands the resolved WEBHOOK_SECRET_KEY to the crypto layer. Call once at
 * startup with the value from the validated environment (the API and the
 * worker resolve `WEBHOOK_SECRET_KEY_FILE` there). Without it (tests,
 * scripts) the key comes from `process.env`.
 *
 * @example
 * configureWebhookSecretKey(env.WEBHOOK_SECRET_KEY);
 */
export function configureWebhookSecretKey(key: string | undefined): void {
  configuredKey = key;
}

/** The webhook secret key, validated for the current environment. */
export function getWebhookSecretKey(): Buffer {
  const raw = configuredKey ?? (process.env["WEBHOOK_SECRET_KEY"] || undefined);
  const production = process.env["NODE_ENV"] === "production";
  if (production && (!raw || raw === DEV_WEBHOOK_SECRET_KEY)) {
    throw new Error(
      "WEBHOOK_SECRET_KEY is missing or uses the public development key; set a unique key in production (`openssl rand -base64 32`)",
    );
  }
  const key = parseEnvelopeKey(raw ?? DEV_WEBHOOK_SECRET_KEY);
  if (!key) {
    throw new Error(
      "WEBHOOK_SECRET_KEY must be base64 of exactly 32 bytes (`openssl rand -base64 32`)",
    );
  }
  return key;
}

type WebhookSecretRef = Extract<EncryptedColumnRef, { table: "webhooks" }>;

/** Seals a webhook signing secret, bound to its row and organization. */
export function sealWebhookSecret(
  plaintext: string,
  ref: WebhookSecretRef,
): string {
  return sealEnvelope(plaintext, encryptedColumnContext(ref), {
    key: getWebhookSecretKey(),
    keyId: WEBHOOK_KEY_ID,
  });
}

/**
 * Opens a sealed webhook signing secret. A failure (wrong key, value moved
 * to another row, tampering) throws an {@link EncryptedColumnError}.
 */
export function openWebhookSecret(
  stored: string,
  ref: WebhookSecretRef,
): string {
  try {
    return openEnvelope(stored, encryptedColumnContext(ref), {
      key: getWebhookSecretKey(),
    });
  } catch (err) {
    if (err instanceof EnvelopeError) {
      throw new EncryptedColumnError(err.code, ref);
    }
    throw err;
  }
}
