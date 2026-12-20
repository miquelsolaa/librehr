import { createHash } from "node:crypto";

/** Where the worker source carries its cache version. */
export const WORKER_VERSION_PLACEHOLDER = "__OFFLINE_CLOCK_VERSION__";

/**
 * A short fingerprint of everything the offline clock is made of. It changes
 * exactly when one of the inputs changes, so a new build with the same
 * offline clock keeps the cache people already have.
 */
export function offlineClockVersion(inputs: readonly string[]): string {
  const hash = createHash("sha256");
  for (const input of inputs) {
    // Length-prefixed, so moving text between two inputs changes the hash.
    hash.update(`${input.length}:`);
    hash.update(input);
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * The service worker as served: its source with the cache version filled
 * in. The worker caches its assets cache-first, so without a new version an
 * edited offline screen or script would never reach a device that already
 * has the old one (TIM-001).
 *
 * @param source the worker source, containing the version placeholder once
 * @param assets the content of every file the worker caches
 */
export function stampOfflineClockWorker(
  source: string,
  assets: readonly string[],
): string {
  const parts = source.split(WORKER_VERSION_PLACEHOLDER);
  if (parts.length !== 2) {
    throw new Error(
      "The offline clock worker must contain its version placeholder exactly once.",
    );
  }
  return parts.join(offlineClockVersion([source, ...assets]));
}
