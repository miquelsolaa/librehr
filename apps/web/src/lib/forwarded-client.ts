import { isIP } from "node:net";
import { z } from "zod";

/** TRUST_PROXY: reverse proxies in front of the web server (0 to 10). */
const TrustProxy = z.coerce.number().int().min(0).max(10).catch(0);

/** The web server's TRUST_PROXY setting; anything invalid counts as 0. */
export function webTrustProxy(raw: string | undefined): number {
  return TrustProxy.parse(raw ?? 0);
}

/**
 * The browser's address, read from the X-Forwarded-For header that the
 * `trustProxy` reverse proxies in front of the web server built (findings
 * 14/28/32). Server-rendered API calls send it on, so the API counts them
 * against the person who asked rather than the web server's own address,
 * which every visitor shares.
 *
 * Each trusted hop appends the address it received the request from, so the
 * client is the `trustProxy`-th entry from the right; entries further left
 * are client-supplied and ignored. Null when no proxy is trusted, the chain
 * is shorter than that, or the entry is not an IP address: the API then
 * falls back to the web server's address, as before.
 *
 * @example
 * forwardedClientAddress("6.6.6.6, 203.0.113.7", 1) // "203.0.113.7"
 */
export function forwardedClientAddress(
  header: string | null | undefined,
  trustProxy: number,
): string | null {
  if (trustProxy <= 0 || !header) return null;
  const chain = header
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const client = chain[chain.length - trustProxy];
  return client !== undefined && isIP(client) !== 0 ? client : null;
}
