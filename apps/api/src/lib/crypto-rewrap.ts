import type { Sql } from "postgres";
import {
  addRewrapCounts,
  listOrganizationIdsForRewrap,
  rewrapOrganization,
  rewrapUserSecrets,
  type RewrapCounts,
  type RewrapLogger,
} from "@librehr/db";

export interface CryptoRewrapResult {
  organizations: number;
  counts: RewrapCounts;
  /** Values that could not be decrypted, in every table. */
  failed: number;
}

/**
 * Rewraps every encrypted value of the instance under the active key (EMP-004):
 * each organization's tenant tables inside its own tenant transaction, then
 * the users' TOTP secrets. `sql` must connect as the schema owner (the
 * migration URL). Idempotent: a second run rewrites nothing.
 */
export async function runCryptoRewrap(
  sql: Sql,
  options: { dryRun: boolean; logger: RewrapLogger; batchSize?: number },
): Promise<CryptoRewrapResult> {
  const total: RewrapCounts = {};
  const organizationIds = await listOrganizationIdsForRewrap(sql);
  for (const organizationId of organizationIds) {
    addRewrapCounts(
      total,
      await rewrapOrganization(sql, organizationId, options),
    );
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
