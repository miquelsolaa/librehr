import { z } from "zod";
import {
  planRetention,
  STATUTORY_DOCUMENT_CATEGORIES,
  type RetentionAction,
  type RetentionCategory,
  type RetentionPlanEntry,
} from "@librehr/core";
import {
  withTenant,
  AuditRepository,
  OrganizationRepository,
  RetentionRepository,
  type RetentionEligibleCounts,
  type Sql,
} from "@librehr/db";
import { isoDateString, parsePayload } from "../lib/payload.js";
import { RETENTION_ENFORCERS } from "../lib/retention-purge.js";

export const RetentionEnforcePayloadSchema = z.object({
  organizationId: z.guid(),
  runDate: isoDateString(),
  /**
   * true: report only, whatever is enabled. Omitted or false: enforce the
   * categories the organization enabled, if the instance allows it.
   */
  dryRun: z.boolean().optional(),
});

export type RetentionEnforcePayload = z.input<
  typeof RetentionEnforcePayloadSchema
>;

export const retentionEnforceSingletonKey = (
  p: z.output<typeof RetentionEnforcePayloadSchema>,
) => `${p.organizationId}:${p.runDate}`;

export const RETENTION_RUN_ACTION = "retention.run";

export interface RetentionEnforceDeps {
  sql: Sql;
  logger: { info(obj: object): void };
  /**
   * Instance switch (`RETENTION_ENFORCEMENT_ENABLED`, default off). While
   * off, every run only reports, whatever organizations enabled.
   */
  enforcementEnabled?: boolean;
}

export interface RetentionCategoryReport {
  action: RetentionAction;
  retentionDays: number;
  source: RetentionPlanEntry["source"];
  /** First local day still kept, `YYYY-MM-DD`. */
  cutoffDate: string;
  /** Rows past the period, counted before any enforcement. */
  eligible: number;
  /** This run deleted or anonymised the category's eligible rows. */
  enforced: boolean;
  /** Rows deleted or anonymised by this run (0 unless enforced). */
  affected: number;
  /**
   * Only on `statutory_documents`: soft-deleted contracts and payslips past
   * the `deleted_documents` grace that this period still holds back. These
   * are NOT eligible; once both periods pass they count under
   * `deleted_documents`.
   */
  heldBack?: number;
}

export interface RetentionEnforceReport {
  organizationId: string;
  runDate: string;
  /** The payload asked for a report only. */
  dryRun: boolean;
  /** The instance allows enforcement (`RETENTION_ENFORCEMENT_ENABLED`). */
  instanceEnforcement: boolean;
  /** At least one category was enforced. */
  enforced: boolean;
  categories: Record<RetentionCategory, RetentionCategoryReport>;
}

/**
 * Which count of the repository each category reports as eligible.
 * `statutory_documents` is a hold, never a basis for deletion: its documents
 * become eligible through `deleted_documents` once both periods passed, so it
 * reports 0 eligible and the documents it holds back as `heldBack`.
 */
const COUNT_OF: Record<
  RetentionCategory,
  Exclude<keyof RetentionEligibleCounts, "statutoryDocumentsHeld"> | null
> = {
  time_records: "timeRecords",
  leave_records: "leaveRecords",
  audit_log: "auditLog",
  deleted_documents: "deletedDocuments",
  statutory_documents: null,
  notifications: "notifications",
  invitations: "invitations",
};

function categoryReport(
  entry: RetentionPlanEntry,
  counts: RetentionEligibleCounts,
  affected: number | null,
): RetentionCategoryReport {
  const key = COUNT_OF[entry.category];
  return {
    action: entry.action,
    retentionDays: entry.retentionDays,
    source: entry.source,
    cutoffDate: entry.cutoffDate,
    eligible: key === null ? 0 : counts[key],
    enforced: affected !== null,
    affected: affected ?? 0,
    ...(entry.category === "statutory_documents"
      ? { heldBack: counts.statutoryDocumentsHeld }
      : {}),
  };
}

function entryFor(
  plan: readonly RetentionPlanEntry[],
  category: RetentionCategory,
): RetentionPlanEntry {
  const found = plan.find((e) => e.category === category);
  if (!found) throw new Error(`retention plan lacks ${category}`);
  return found;
}

/**
 * Retention run of one organization (ADM-005, issues #32 and #193).
 *
 * Plans every category from the organization's configured periods (or the
 * core defaults) in its time zone and counts the rows past each period.
 * A category is then enforced (its eligible rows deleted or anonymised) only
 * when all of these hold: the payload is not a dry run, the instance allows
 * enforcement, the organization enabled the category and the category has
 * an enforcer. Both switches are off by default while counsel has not
 * confirmed the periods, so by default every run is a report.
 *
 * Counting, enforcement and the one `retention.run` audit entry share a
 * transaction under the organization's RLS context. Re-running for the same
 * runDate is safe: enforcement only touches rows past the cutoff, so a second
 * run affects nothing more and only adds another audit entry. The audit
 * metadata, the job output and the logs hold ids, dates and counts only,
 * never names, titles or file names.
 */
export async function handleRetentionEnforce(
  job: { id: string; data: unknown },
  deps: RetentionEnforceDeps,
): Promise<RetentionEnforceReport> {
  const data = parsePayload(
    "retention.enforce",
    RetentionEnforcePayloadSchema,
    job.data,
  );
  const dryRun = data.dryRun ?? false;
  const instanceEnforcement = deps.enforcementEnabled ?? false;
  const retentionRepo = new RetentionRepository();
  const orgRepo = new OrganizationRepository();
  const auditRepo = new AuditRepository();

  const report = await withTenant(
    deps.sql,
    { organizationId: data.organizationId },
    async (tx) => {
      const plan = planRetention({
        runDate: data.runDate,
        timeZone: await orgRepo.getBusinessTimeZone(tx),
        configured: await retentionRepo.listPolicies(tx),
      });
      const cutoff = (c: RetentionCategory) => entryFor(plan, c).cutoffInstant;
      const counts = await retentionRepo.countEligible(tx, {
        timeRecords: cutoff("time_records"),
        leaveRecords: entryFor(plan, "leave_records").cutoffDate,
        auditLog: cutoff("audit_log"),
        deletedDocuments: cutoff("deleted_documents"),
        statutoryDocuments: cutoff("statutory_documents"),
        statutoryDocumentCategories: STATUTORY_DOCUMENT_CATEGORIES,
        notifications: cutoff("notifications"),
        invitations: cutoff("invitations"),
      });

      const affected = new Map<RetentionCategory, number>();
      const enforcing = !dryRun && instanceEnforcement;
      for (const entry of enforcing ? plan : []) {
        const enforcer = RETENTION_ENFORCERS[entry.category];
        if (entry.enforcementEnabled && enforcer) {
          affected.set(entry.category, await enforcer(tx, entry));
        }
      }

      const categories = Object.fromEntries(
        plan.map((e) => [
          e.category,
          categoryReport(e, counts, affected.get(e.category) ?? null),
        ]),
      ) as Record<RetentionCategory, RetentionCategoryReport>;
      const enforced = affected.size > 0;

      await auditRepo.log(tx, {
        action: RETENTION_RUN_ACTION,
        resourceType: "organization",
        resourceId: data.organizationId,
        metadata: {
          runDate: data.runDate,
          dryRun,
          instanceEnforcement,
          enforced,
          categories,
        },
      });
      return {
        organizationId: data.organizationId,
        runDate: data.runDate,
        dryRun,
        instanceEnforcement,
        enforced,
        categories,
      };
    },
  );

  deps.logger.info({
    msg: report.enforced
      ? "retention run finished"
      : "retention dry-run report finished",
    requirement: "ADM-005",
    jobId: job.id,
    organizationId: data.organizationId,
    runDate: data.runDate,
    dryRun,
    instanceEnforcement,
    eligible: Object.fromEntries(
      Object.entries(report.categories).map(([c, r]) => [c, r.eligible]),
    ),
    affected: Object.fromEntries(
      Object.entries(report.categories)
        .filter(([, r]) => r.enforced)
        .map(([c, r]) => [c, r.affected]),
    ),
    statutoryDocumentsHeldBack: report.categories.statutory_documents.heldBack,
  });
  return report;
}
