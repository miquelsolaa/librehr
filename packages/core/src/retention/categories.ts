/**
 * Retention categories for ADM-005 (issue #32).
 *
 * Single source for the categories the retention job reports on, their
 * default periods and their legal floors. Migration 0042 mirrors the category
 * list and the floors as CHECK constraints on `retention_policies`, so the
 * API, the worker and the database agree.
 *
 * Every period except the `time_records` floor is a default that an
 * organization can change (a row in `retention_policies`). The defaults are
 * the maintainers' recommendation and are pending confirmation by counsel
 * (COMPLIANCE.md section 5); none of them is legal advice.
 *
 * A category whose action is not `report_only` can be enforced, but only
 * when the organization switched enforcement on for it (a
 * `retention_policies.enforcement_enabled` row, default off) and the instance
 * allows enforcement (`RETENTION_ENFORCEMENT_ENABLED`, default off). Until
 * counsel confirms the periods, both switches stay off by default and the job
 * only reports.
 */

export const RETENTION_CATEGORIES = [
  "time_records",
  "leave_records",
  "audit_log",
  "deleted_documents",
  "statutory_documents",
  "notifications",
  "invitations",
] as const;

export type RetentionCategory = (typeof RETENTION_CATEGORIES)[number];

/** What enforcement may do once a record is past its period. */
export type RetentionAction = "delete" | "anonymize" | "report_only";

/**
 * The date a period is measured from:
 * - `occurred_at`: when the recorded fact happened (a clock event);
 * - `created_at`: when the row was written;
 * - `deleted_at`: when a user soft-deleted it (DOC-001);
 * - `employment_end`: the employee's termination date;
 * - `closed_at`: when an invitation was accepted or expired.
 */
export type RetentionBasis =
  "occurred_at" | "created_at" | "deleted_at" | "employment_end" | "closed_at";

export interface RetentionCategoryDefinition {
  /** Minimum the law requires, in days; `null` when no floor applies. */
  legalMinimumDays: number | null;
  /** Default period in days when the organization configured none. */
  defaultDays: number;
  action: RetentionAction;
  basis: RetentionBasis;
}

/** Upper bound of a configured period (about 100 years). */
export const RETENTION_MAX_DAYS = 36525;

/** Four calendar years, including one leap day. */
const FOUR_YEARS_DAYS = 1461;

/**
 * Document categories an employer usually has to keep for years after issue
 * (tax and Social Security periods). A soft-deleted document in one of them
 * is held back until it is older than the `statutory_documents` period, even
 * once its `deleted_documents` grace has passed (decision 2B on issue #32).
 */
export const STATUTORY_DOCUMENT_CATEGORIES = ["contracts", "payslips"] as const;

export const RETENTION_CATEGORY_DEFINITIONS: Readonly<
  Record<RetentionCategory, RetentionCategoryDefinition>
> = {
  // Estatuto de los Trabajadores art. 34.9: time records are kept 4 years.
  // Report-only: deleting breaks the TIM-002 hash chain (follow-up issue).
  time_records: {
    legalMinimumDays: FOUR_YEARS_DAYS,
    defaultDays: FOUR_YEARS_DAYS,
    action: "report_only",
    basis: "occurred_at",
  },
  // Needs ADM-004 anonymization before anything can be removed.
  leave_records: {
    legalMinimumDays: null,
    defaultDays: FOUR_YEARS_DAYS,
    action: "report_only",
    basis: "employment_end",
  },
  // Append-only audit trail. Enforcement deletes entries past the period
  // except the newest of each AUDIT_LOG_KEPT_ACTIONS (issue #193) and
  // AUDIT_LOG_TIME_RECORD_PREFIXES entries younger than
  // AUDIT_LOG_TIME_RECORD_FLOOR_DAYS (migration 0080).
  audit_log: {
    legalMinimumDays: null,
    defaultDays: 1095,
    action: "delete",
    basis: "created_at",
  },
  // Grace period after a DOC-001 soft delete.
  deleted_documents: {
    legalMinimumDays: null,
    defaultDays: 30,
    action: "report_only",
    basis: "deleted_at",
  },
  // Hold-back for soft-deleted STATUTORY_DOCUMENT_CATEGORIES documents.
  statutory_documents: {
    legalMinimumDays: null,
    defaultDays: FOUR_YEARS_DAYS,
    action: "report_only",
    basis: "created_at",
  },
  notifications: {
    legalMinimumDays: null,
    defaultDays: 365,
    action: "report_only",
    basis: "created_at",
  },
  // Accepted or expired invitations.
  invitations: {
    legalMinimumDays: null,
    defaultDays: 90,
    action: "report_only",
    basis: "closed_at",
  },
};

/**
 * Audit actions whose newest entry later runs read back, so an audit_log
 * purge always keeps the newest entry of each, however old: the chain
 * verifier compares against the heads of its last `time.chain_verified`, and
 * the settings page shows the last `retention.run` report.
 */
export const AUDIT_LOG_KEPT_ACTIONS = [
  "retention.run",
  "time.chain_verified",
  "audit.chain_verified",
] as const;

/**
 * Audit actions that document access to and issue of working-time records
 * (TIM-006 exports, TIM-008 inspector reads and audit-log exports, TIM-003
 * corrections; an auditor's audit-log export is `inspector.audit_log_export`): an
 * audit_log purge keeps them for {@link AUDIT_LOG_TIME_RECORD_FLOOR_DAYS},
 * whatever period the organization configured, so an issued export or an
 * inspector access stays traceable as long as the records themselves (ET
 * art. 34.9). Migration 0080 enforces the same floor in the database.
 */
export const AUDIT_LOG_TIME_RECORD_PREFIXES = ["time.", "inspector."] as const;

/** Four years, as for `time_records`. */
export const AUDIT_LOG_TIME_RECORD_FLOOR_DAYS = FOUR_YEARS_DAYS;

/**
 * Whether a category has an enforcement path at all. `report_only`
 * categories are only counted, whatever the organization configured.
 *
 * @example
 * isRetentionEnforceable("audit_log"); // true
 * isRetentionEnforceable("deleted_documents"); // false (issue #191)
 */
export function isRetentionEnforceable(category: RetentionCategory): boolean {
  return RETENTION_CATEGORY_DEFINITIONS[category].action !== "report_only";
}

export function isRetentionCategory(value: string): value is RetentionCategory {
  return (RETENTION_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Throws a RangeError unless `days` is a whole number of days from the
 * category's legal floor (or 1) up to {@link RETENTION_MAX_DAYS}. Callers
 * that accept a period from a user validate it with this before storing it.
 *
 * @example
 * assertRetentionDays("notifications", 180); // ok
 * assertRetentionDays("time_records", 365); // throws: below the 4-year floor
 */
export function assertRetentionDays(
  category: RetentionCategory,
  days: number,
): void {
  const floor = RETENTION_CATEGORY_DEFINITIONS[category].legalMinimumDays ?? 1;
  if (!Number.isInteger(days) || days < floor || days > RETENTION_MAX_DAYS) {
    throw new RangeError(
      `retention days for ${category} must be an integer from ${floor} to ${RETENTION_MAX_DAYS}`,
    );
  }
}
