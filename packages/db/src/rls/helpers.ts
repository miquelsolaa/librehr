// Tenant tables that have organization_id column
export const TENANT_TABLES = [
  "legal_entities",
  "locations",
  "departments",
  "memberships",
  "invitations",
  "employees",
  "employments",
  "leave_ledger",
  "leave_types",
  "leave_policies",
  "leave_policy_assignments",
  "holiday_calendars",
  "holidays",
  "leave_requests",
  "notifications",
  "notice_email_outbox",
  "time_events",
  "time_event_chain_heads",
  "schedules",
  "schedule_rules",
  "employee_schedules",
  "time_corrections",
  "documents",
  "document_versions",
  "document_acknowledgements",
  "checklist_templates",
  "checklist_template_tasks",
  "checklist_instances",
  "checklist_tasks",
  "audit_log",
  "audit_chain_links",
  "personal_access_tokens",
  "custom_field_definitions",
  "custom_field_values",
  "emergency_contacts",
  "time_bank_records",
  "blackout_periods",
  "approval_delegations",
  "sso_configurations",
  "sso_identities",
  "sso_login_requests",
  "document_templates",
  "webhooks",
  "webhook_delivery_outbox",
  "shift_templates",
  "shift_patterns",
  "shift_pattern_steps",
  "shift_assignments",
  "shift_swaps",
  "timesheet_closures",
  "time_exports",
  "time_export_files",
  "retention_policies",
  "working_time_policies",
  "org_groups",
  "employee_memberships",
  "calendar_feed_tokens",
] as const;

export type TenantTable = (typeof TENANT_TABLES)[number];

export function isTenantTable(tableName: string): boolean {
  return (TENANT_TABLES as readonly string[]).includes(tableName);
}

/**
 * Public tables that have an organization_id column but are deliberately not
 * in TENANT_TABLES, each with the reason. rls-catalog.int.test.ts fails when a
 * table with organization_id is in neither list, so a new tenant table cannot
 * ship without forced RLS by accident. Keep this list empty where possible.
 */
export const RLS_EXEMPT: Readonly<Record<string, string>> = {
  sessions:
    "Global, user-scoped table (0019): organization_id only records which organization the session signed into. The runtime role has no direct privilege on it (0057, TEN-1): sessions are read by bearer-token hash, before any tenant context exists, through librehr_auth_session* functions, and written through the librehr_auth_*session* functions.",
};
