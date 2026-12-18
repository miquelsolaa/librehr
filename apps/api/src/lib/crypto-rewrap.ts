import type { Sql } from "postgres";
import {
  addRewrapCounts,
  listOrganizationIdsForRewrap,
  rewrapOrganization,
  rewrapUserSecrets,
  type RewrapCounts,
  type RewrapLogger,
} from "@librehr/db";
import type { StoragePort } from "../ports/storage.js";
import { rewrapOrganizationDocuments } from "./document-file-rewrap.js";

export interface CryptoRewrapResult {
  organizations: number;
  counts: RewrapCounts;
  /** Values and document files that could not be decrypted, in every table. */
  failed: number;
}

/**
 * Rewraps every encrypted value of the instance under the active key (EMP-004):
 * each organization's tenant tables inside its own tenant transaction, then,
 * when `storage` is given, its stored document files, then the users' TOTP
 * secrets. `sql` must connect as the schema owner (the migration URL).
 * Idempotent: a second run rewrites nothing.
 */
export async function runCryptoRewrap(
  sql: Sql,
  options: {
    dryRun: boolean;
    logger: RewrapLogger;
    /** Document storage; null skips the document file pass. */
    storage: StoragePort | null;
    batchSize?: number;
  },
): Promise<CryptoRewrapResult> {
  const total: RewrapCounts = {};
  const organizationIds = await listOrganizationIdsForRewrap(sql);
  for (const organizationId of organizationIds) {
    addRewrapCounts(
      total,
      await rewrapOrganization(sql, organizationId, options),
    );
    if (options.storage) {
      addRewrapCounts(
        total,
        await rewrapOrganizationDocuments(
          sql,
          options.storage,
          organizationId,
          options,
        ),
      );
    }
  }
  addRewrapCounts(total, await rewrapUserSecrets(sql, options));
  const failed = Object.values(total).reduce((n, c) => n + c.failed, 0);
  options.logger.info({
    msg: "crypto rewrap: finished",
    dryRun: options.dryRun,
    organizations: organizationIds.length,
    counts: total,
  });
  return { organizations: organizationIds.length, counts: total, failed };
}
