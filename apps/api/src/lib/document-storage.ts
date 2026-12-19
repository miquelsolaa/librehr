import crypto from "node:crypto";
import { encryptEnvelope } from "@librehr/db";
import type { StoragePort } from "../ports/storage.js";

/**
 * Envelope-encrypts a file (AES-256-GCM, DOC-004) and writes it to storage.
 * Call it outside any database transaction: encryption and the storage write
 * are slow, and a transaction would hold a pooled connection meanwhile.
 * Returns the SHA-256 of the plain bytes, as stored on the document version.
 */
export async function storeEncryptedDocument(
  storage: StoragePort,
  storageKey: string,
  bytes: Buffer,
): Promise<string> {
  const encrypted = encryptEnvelope(bytes.toString("base64"));
  await storage.put(
    storageKey,
    Buffer.from(encrypted, "utf-8"),
    "application/octet-stream",
  );
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/**
 * Removes stored files whose metadata was not committed. Best effort: a file
 * that cannot be deleted is left for storage housekeeping, and the original
 * error is the one the caller reports.
 */
export async function discardStoredDocuments(
  storage: StoragePort,
  storageKeys: readonly string[],
): Promise<void> {
  for (const key of storageKeys) {
    await storage.delete(key).catch(() => undefined);
  }
}

/**
 * Runs the metadata transaction of files already in storage; when it fails,
 * the files are removed before the error is rethrown, so a rolled-back
 * insert leaves no orphaned object. `storageKeys` is read when the cleanup
 * runs, so `record` may also store files and add their keys as it goes.
 */
export async function recordStoredDocuments<T>(
  storage: StoragePort,
  storageKeys: readonly string[],
  record: () => Promise<T>,
): Promise<T> {
  try {
    return await record();
  } catch (err) {
    await discardStoredDocuments(storage, storageKeys);
    throw err;
  }
}
