import crypto from "node:crypto";
import type { Sql } from "postgres";
import {
  AuditRepository,
  DocumentFileRewrapRepository,
  EnvelopeError,
  decryptEnvelope,
  encryptEnvelope,
  getEnvelopeKeyring,
  withTenant,
  type DocumentFileForRewrap,
  type RewrapColumnCounts,
  type RewrapCounts,
  type RewrapLogger,
} from "@librehr/db";
import type { StoragePort } from "../ports/storage.js";

/** Counts key of the document file pass, next to the `<table>.<column>` ones. */
export const DOCUMENT_FILE_COUNTS_KEY = "document_versions.file";

export interface DocumentRewrapOptions {
  dryRun?: boolean | undefined;
  /** Versions read per batch. */
  batchSize?: number | undefined;
  logger?: RewrapLogger | undefined;
}

type FileDecision =
  | { outcome: "current" }
  | { outcome: "rewrap"; sealed: string }
  | { outcome: "failed"; code: string };

function payloadKeyId(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { keyId?: unknown } | null;
    return typeof parsed?.keyId === "string" ? parsed.keyId : null;
  } catch {
    return null;
  }
}

/**
 * Decides what to do with one stored file. Files are version 1 envelopes of
 * the base64 bytes (document-storage.ts); a file is current when it names the
 * active key and opens with it. Anything else is opened with the whole
 * keyring, checked against the SHA-256 recorded at upload and sealed again
 * under the active key.
 */
function decideFile(
  stored: Buffer,
  file: DocumentFileForRewrap,
  ring: { activeId: string; active: Buffer },
): FileDecision {
  const text = stored.toString("utf-8");
  if (payloadKeyId(text) === ring.activeId) {
    try {
      decryptEnvelope(text, ring.active);
      return { outcome: "current" };
    } catch {
      // Labelled with the active id but not sealed by it: try every key.
    }
  }
  let base64: string;
  try {
    base64 = decryptEnvelope(text);
  } catch (err) {
    if (err instanceof EnvelopeError)
      return { outcome: "failed", code: err.code };
    throw err;
  }
  const digest = crypto
    .createHash("sha256")
    .update(Buffer.from(base64, "base64"))
    .digest("hex");
  if (digest !== file.sha256Hash)
    return { outcome: "failed", code: "HASH_MISMATCH" };
  return { outcome: "rewrap", sealed: encryptEnvelope(base64) };
}

/**
 * Re-encrypts one organization's stored document files under the active key
 * (audit finding 37). Each file that is not current is decrypted, checked
 * against its recorded SHA-256, written to a new storage key, and the version
 * row is moved to it in a tenant transaction; then the old file is deleted.
 * A crash at any point leaves the version pointing at a readable file, so the
 * pass is resumable, and a second run rewrites nothing. Logs carry version
 * ids and codes, never file contents, names or storage keys.
 *
 * @example
 * const counts = await rewrapOrganizationDocuments(ownerSql, storage, orgId, { logger });
 * counts["document_versions.file"]?.rewrapped; // e.g. 40
 */
export async function rewrapOrganizationDocuments(
  sql: Sql,
  storage: StoragePort,
  organizationId: string,
  options: DocumentRewrapOptions = {},
): Promise<RewrapCounts> {
  const repo = new DocumentFileRewrapRepository();
  const ring = getEnvelopeKeyring();
  const batchSize = options.batchSize ?? 100;
  const tally: RewrapColumnCounts = {
    scanned: 0,
    current: 0,
    rewrapped: 0,
    failed: 0,
    changed: 0,
  };
  const inTenant = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(sql, { organizationId }, fn);
  const fail = (file: DocumentFileForRewrap, code: string) => {
    tally.failed += 1;
    options.logger?.warn({
      msg: "crypto rewrap: document file cannot be decrypted, left unchanged",
      organizationId,
      versionId: file.id,
      code,
    });
  };

  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const files = await inTenant((tx) => repo.listBatch(tx, after, batchSize));
    for (const file of files) {
      tally.scanned += 1;
      const stored = await storage.get(file.storageKey).catch(() => undefined);
      if (stored === undefined) {
        fail(file, "STORAGE_READ_FAILED");
        continue;
      }
      if (stored === null) {
        fail(file, "FILE_MISSING");
        continue;
      }
      const decision = decideFile(stored, file, ring);
      if (decision.outcome === "current") {
        tally.current += 1;
        continue;
      }
      if (decision.outcome === "failed") {
        fail(file, decision.code);
        continue;
      }
      if (options.dryRun) {
        tally.rewrapped += 1;
        continue;
      }
      // A fresh key without the file name, like a new version's upload.
      const newKey = `orgs/${organizationId}/docs/${crypto.randomUUID()}`;
      await storage.put(
        newKey,
        Buffer.from(decision.sealed, "utf-8"),
        "application/octet-stream",
      );
      const moved = await inTenant((tx) =>
        repo.moveToStorageKey(tx, file.id, file.storageKey, newKey),
      );
      if (!moved) {
        tally.changed += 1;
        await storage.delete(newKey).catch(() => undefined);
        continue;
      }
      tally.rewrapped += 1;
      try {
        await storage.delete(file.storageKey);
      } catch {
        options.logger?.warn({
          msg: "crypto rewrap: old copy of a document file could not be deleted",
          organizationId,
          versionId: file.id,
        });
      }
    }
    const last = files[files.length - 1];
    if (!last || files.length < batchSize) break;
    after = last.id;
  }

  const counts: RewrapCounts = { [DOCUMENT_FILE_COUNTS_KEY]: tally };
  if (!options.dryRun && (tally.rewrapped > 0 || tally.failed > 0)) {
    await inTenant((tx) =>
      new AuditRepository().log(tx, {
        actorId: null,
        action: "crypto.rewrap",
        resourceType: "organization",
        resourceId: organizationId,
        metadata: { keyId: ring.activeId, counts },
      }),
    );
  }
  options.logger?.info({
    msg: "crypto rewrap: organization documents done",
    organizationId,
    dryRun: options.dryRun === true,
    counts,
  });
  return counts;
}
