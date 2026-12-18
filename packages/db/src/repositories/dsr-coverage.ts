import type { DataSubjectExportDump } from "./dsr.repository.js";

/**
 * Where a column that identifies a person ends up in the ADM-004 data-subject
 * export (GDPR art. 15/20): the export section that carries it, or the reason
 * it is deliberately left out.
 */
export type DsrColumnCoverage =
  { exported: keyof DataSubjectExportDump } | { excluded: string };

const ACTOR =
  "Records which person acted on someone else's record; exporting it would disclose other people's data. The person's own records are exported in full.";
const CREDENTIAL =
  "Single-use hashed credential that expires within hours; exporting it would weaken account security and it holds no other personal data.";

/**
 * Every public table column that identifies a person, keyed `table.column`.
 * dsr-coverage.int.test.ts fails when a migration adds a column that matches
 * the rule below and is missing here, so a new personal-data table cannot
 * ship without a decision about the export. The rule: a foreign key to
 * employees(id) or users(id), or a column named employee_id, user_id,
 * *_employee_id, *_user_id, actor_id, *_by, *_by_id, email or recipient.
 */
export const DSR_COLUMN_COVERAGE: Readonly<Record<string, DsrColumnCoverage>> =
  {
    "employees.email": { exported: "employee" },
    "employees.user_id": { exported: "employee" },
    "employees.manager_id": { exported: "employee" },
    "users.email": { exported: "account" },
    "memberships.user_id": { exported: "account" },
    "personal_access_tokens.user_id": { exported: "accessTokens" },
    "sso_identities.user_id": { exported: "ssoIdentities" },
    "invitations.email": { exported: "invitations" },
    "invitations.invited_by_id": { excluded: ACTOR },
    "notifications.user_id": { exported: "notifications" },
    "employments.employee_id": { exported: "employmentPeriods" },
    "employee_memberships.employee_id": { exported: "memberships" },
    "employee_memberships.created_by": { excluded: ACTOR },
    "employee_memberships.ended_by": { excluded: ACTOR },
    "custom_field_values.employee_id": { exported: "customFields" },
    "emergency_contacts.employee_id": { exported: "emergencyContacts" },
    "departments.lead_employee_id": { exported: "leadRoles" },
    "org_groups.lead_employee_id": { exported: "leadRoles" },
    "leave_ledger.employee_id": { exported: "leaveSummary" },
    "leave_requests.employee_id": { exported: "leaveSummary" },
    "leave_requests.approver_id": { excluded: ACTOR },
    "leave_policy_assignments.employee_id": {
      exported: "leavePolicyAssignments",
    },
    "approval_delegations.manager_employee_id": {
      exported: "approvalDelegations",
    },
    "approval_delegations.delegate_employee_id": {
      exported: "approvalDelegations",
    },
    "time_events.employee_id": { exported: "timeRecords" },
    "time_events.actor_id": { excluded: ACTOR },
    "time_event_chain_heads.employee_id": {
      excluded:
        "Tamper-evidence hash of the latest time event; it holds no data beyond what timeRecords already exports.",
    },
    "time_corrections.employee_id": { exported: "timeCorrections" },
    "time_corrections.approver_id": { excluded: ACTOR },
    "time_bank_records.employee_id": { exported: "timeBankRecords" },
    "time_bank_records.actor_id": { excluded: ACTOR },
    "timesheet_closures.employee_id": { exported: "timesheetClosures" },
    "timesheet_closures.actor_id": { excluded: ACTOR },
    "employee_schedules.employee_id": { exported: "schedules" },
    "shift_assignments.employee_id": { exported: "shiftAssignments" },
    "shift_swaps.requester_id": { exported: "shiftSwaps" },
    "shift_swaps.target_employee_id": { exported: "shiftSwaps" },
    "shift_swaps.approver_id": { excluded: ACTOR },
    "documents.employee_id": { exported: "documents" },
    "documents.created_by_id": { excluded: ACTOR },
    "document_versions.uploaded_by_id": { excluded: ACTOR },
    "document_acknowledgements.employee_id": {
      exported: "documentAcknowledgements",
    },
    "document_templates.created_by_id": { excluded: ACTOR },
    "checklist_instances.employee_id": { exported: "checklistTasks" },
    "checklist_tasks.assignee_employee_id": { exported: "checklistTasks" },
    "checklist_tasks.completed_by_id": { excluded: ACTOR },
    "audit_log.actor_id": { exported: "auditEntries" },
    "time_exports.requested_by": { excluded: ACTOR },
    "retention_policies.updated_by": { excluded: ACTOR },
    "email_verification_tokens.user_id": { excluded: CREDENTIAL },
    "email_verification_tokens.email": { excluded: CREDENTIAL },
    "login_email_change_tokens.user_id": { excluded: CREDENTIAL },
    "password_reset_tokens.user_id": { excluded: CREDENTIAL },
    "calendar_feed_tokens.user_id": { excluded: CREDENTIAL },
    "working_time_policies.updated_by": { excluded: ACTOR },
    "sessions.user_id": {
      excluded:
        "Sessions are global to the account across organizations and the runtime role cannot read the table (0057); exporting them from one organization would disclose sign-ins to others. The person sees their live sessions in their account settings.",
    },
    "notice_email_outbox.recipient": {
      excluded:
        "Transient queue of notice emails, deleted once sent or after 72 hours. The runtime API role may only insert into it (migration 0077), and the notices themselves are exported in notifications.",
    },
  };

/**
 * Tables that hold data about a person without a column the rule above
 * detects, with the decision about each.
 */
export const DSR_TABLE_COVERAGE: Readonly<Record<string, DsrColumnCoverage>> = {
  webhook_delivery_outbox: {
    excluded:
      "Event payloads queued for the organization's webhook receivers (employee and leave ids, dates). The runtime API role may only insert into it (migration 0079), and finished rows are purged after WEBHOOK_DELIVERY_RETENTION_DAYS. The records the events describe are exported in their own sections.",
  },
};
