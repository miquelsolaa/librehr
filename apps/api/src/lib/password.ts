import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const KEY_LENGTH = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = (await scrypt(password, salt, KEY_LENGTH)) as Buffer;
  return `scrypt$${salt}$${key.toString("hex")}`;
}

/**
 * A fixed salt for the decoy derivation below. Not a secret: the result is
 * never compared with anything that could match.
 */
const DECOY_SALT = "00000000000000000000000000000000";

/**
 * Checks `password` against a stored `scrypt$salt$key` hash. Always derives
 * one key, also when there is no usable stored hash (unknown email, an
 * SSO-only account, a malformed value): otherwise a fast refusal would tell
 * an attacker which addresses have accounts (AUTH-001, OWASP ASVS 2.2). The
 * decoy result is discarded and the answer is false.
 */
export async function verifyPassword(
  password: string,
  stored: string | null,
): Promise<boolean> {
  const parts = (stored ?? "").split("$");
  const wellFormed =
    parts.length === 3 &&
    parts[0] === "scrypt" &&
    /^[0-9a-f]{32}$/.test(parts[1] ?? "") &&
    /^[0-9a-f]{128}$/.test(parts[2] ?? "");
  if (!wellFormed) {
    await scrypt(password, DECOY_SALT, KEY_LENGTH);
    return false;
  }
  const expected = Buffer.from(parts[2]!, "hex");
  const actual = (await scrypt(password, parts[1]!, KEY_LENGTH)) as Buffer;
  return timingSafeEqual(actual, expected);
}
