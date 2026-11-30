// Base64 checks that run on the encoded string, before anything is decoded,
// so an upload can be refused without allocating its bytes (DOC-004).

const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const CANONICAL = /^[A-Za-z0-9+/]*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * True when `s` is standard, padded base64 (RFC 4648 section 4) with no
 * whitespace and zero unused bits, which is exactly what `btoa`,
 * `FileReader.readAsDataURL` and `Buffer#toString("base64")` produce. Node's
 * decoder silently skips characters outside the alphabet, so this is the
 * only place malformed input is caught.
 *
 * @example
 * isCanonicalBase64("JVBERi0="); // true
 * isCanonicalBase64("JVBER i0="); // false (space)
 * isCanonicalBase64("JVBERi1="); // false (non-zero unused bits)
 */
export function isCanonicalBase64(s: string): boolean {
  if (s.length % 4 !== 0 || !CANONICAL.test(s)) return false;
  const padding = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  if (padding === 0) return true;
  const last = ALPHABET.indexOf(s.charAt(s.length - padding - 1));
  // One padding char leaves 2 unused bits, two leave 4.
  const unusedMask = padding === 1 ? 0b11 : 0b1111;
  return (last & unusedMask) === 0;
}

/**
 * Number of bytes `s` decodes to, computed from its length alone.
 *
 * @example
 * base64DecodedLength("JVBERi0="); // 5
 * base64DecodedLength(""); // 0
 */
export function base64DecodedLength(s: string): number {
  const padding = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  return Math.floor(((s.length - padding) * 3) / 4);
}
