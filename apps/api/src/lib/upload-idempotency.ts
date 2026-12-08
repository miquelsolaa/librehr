/**
 * Idempotency-Key for document uploads (council decision D-19 follow-up).
 *
 * The key is optional. When a client sends one, retrying it by the same
 * uploader returns the document that key created, without a second file,
 * audit entry or notice. A missing key keeps the old behaviour.
 */

/** 8 to 128 characters of letters, digits and `._:-`; anything else is refused. */
const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export type IdempotencyKeyResult =
  { ok: true; key: string | null } | { ok: false };

/** Reads the header; an absent key is allowed, a malformed one is refused. */
export function readIdempotencyKey(
  header: string | undefined,
): IdempotencyKeyResult {
  if (header === undefined) return { ok: true, key: null };
  const key = header.trim();
  return KEY_PATTERN.test(key) ? { ok: true, key } : { ok: false };
}

/** Postgres unique violation (SQLSTATE 23505), as the postgres driver reports it. */
export function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "23505"
  );
}
