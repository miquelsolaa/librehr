import crypto from "node:crypto";

/**
 * ORG-001: the first-run wizard is reachable as soon as the stack starts, so
 * it only accepts a caller who holds the operator's setup token. The token is
 * derived from SESSION_SECRET: every replica computes the same value without
 * storage, and only someone with access to the server configuration (or the
 * `setup-token` CLI inside the container) can read it. It is never logged.
 */
const SETUP_TOKEN_CONTEXT = "librehr:setup-token:v1";

/** 32 base64url characters: 192 bits of the HMAC. */
const SETUP_TOKEN_LENGTH = 32;

/**
 * Derives the setup token from the server secret.
 *
 * @example
 * deriveSetupToken("a-secret-of-at-least-32-characters-long");
 * // => a stable 32-character base64url string for that secret
 */
export function deriveSetupToken(sessionSecret: string): string {
  return crypto
    .createHmac("sha256", sessionSecret)
    .update(SETUP_TOKEN_CONTEXT)
    .digest("base64url")
    .slice(0, SETUP_TOKEN_LENGTH);
}

/**
 * The token the wizard expects: the operator's SETUP_TOKEN override when set,
 * otherwise the value derived from SESSION_SECRET. Null when neither exists
 * (or the secret is too short), which keeps the wizard closed instead of
 * accepting a token derived from a weak or missing key.
 */
export function resolveSetupToken(input: {
  setupToken?: string | undefined;
  sessionSecret?: string | undefined;
}): string | null {
  if (input.setupToken) return input.setupToken;
  if (input.sessionSecret && input.sessionSecret.length >= 32) {
    return deriveSetupToken(input.sessionSecret);
  }
  return null;
}

/**
 * Constant-time comparison. Both sides are hashed first, so the comparison
 * runs on equal-length digests and leaks neither the length nor a prefix of
 * the expected token.
 */
export function setupTokenMatches(
  given: string | undefined | null,
  expected: string | null,
): boolean {
  if (!given || !expected) return false;
  const a = crypto.createHash("sha256").update(given, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}
