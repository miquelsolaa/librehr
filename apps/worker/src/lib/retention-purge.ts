import {
  AUDIT_LOG_KEPT_ACTIONS,
  type RetentionCategory,
  type RetentionPlanEntry,
} from "@librehr/core";
import { RetentionRepository, type TenantTx } from "@librehr/db";

/**
 * Enforcement of one category inside the run's tenant transaction: deletes
 * or anonymises the records past `entry`'s cutoff and returns how many. The
 * database functions behind each re-check the organization's switch and
 * period, so a wrong cutoff fails instead of deleting early.
 */
export type RetentionEnforcer = (
  tx: TenantTx,
  entry: RetentionPlanEntry,
) => Promise<number>;

const repo = new RetentionRepository();

/**
 * Enforcers by category. A category is enforced only when it is listed here,
 * its core action is not `report_only`, the organization enabled it and the
 * instance allows enforcement. Categories without an entry are only counted.
 */
export const RETENTION_ENFORCERS: Partial<
  Record<RetentionCategory, RetentionEnforcer>
> = {
  audit_log: (tx, entry) =>
    repo.purgeAuditLog(tx, entry.cutoffInstant, AUDIT_LOG_KEPT_ACTIONS),
};
