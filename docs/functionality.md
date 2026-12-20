# Functionality and screen coverage

This is an inventory of the current checkout, not a claim that every requirement
or workflow is complete. A route being present means its screen or endpoint has
been implemented; it does not establish that every action, role, error state,
locale, or accessibility requirement has been verified. `PRD.md` describes the
target product; this document describes what exists today. For the dated release snapshot and current gaps, see [current status](status.md).
The redesign audit and its outstanding work are tracked in
[the redesign plan](plans/2026-11-04-app-redesign-audit-plan.md).

All web paths below have a locale prefix (`/ca`, `/es`, or `/en`). Actions are
subject to the API's permissions, tenant scope, and configuration. Screenshots in
the README use fictional data and do not demonstrate a live integration.

## Web screens present

- **Sign in** (`/sign-in`): Email and password sign-in, with a link to password reset.

- **Forgot password** (`/forgot-password`): Asks for a password reset link (AUTH-001). Shows the
  same confirmation whether or not the email belongs to an account; keyboard focus moves to the next
  action after submission.

- **Reset password** (`/reset-password`): Sets a new password from an emailed link that expires in 1
  hour and works once (AUTH-001). Signs the account out everywhere and revokes its personal access
  tokens; two-factor settings stay on.

- **First-run setup** (`/setup`): Organization setup form; not the complete seven-step target
  wizard.

- **Invitation** (`/invite/[token]`): View and accept an invitation.

- **Home** (`/home`): Clock and overview cards, using account data when available.

- **People** (`/people`): Employee directory and invitation flow. Directory pages show 20 employees,
  ordered by surname and given name with a stable order for identical names. Use Previous or Next to
  move through results. Changing a filter returns to the first page.

- **Employee** (`/people/[id]`): Profile and selected actions including self-service, emergency
  contacts, custom fields, termination (refused with `409 LAST_ADMIN` for the organization's last
  active administrator, also when dated in the future), an admin reset of another member's lost
  second factor (AUTH-003; not their own, not an account with any membership in another
  organization, even a lapsed one, not the only break-glass admin while SSO is required: the
  operator's `reset-two-factor` command covers those), sensitive-field reveal,
  kiosk PIN, and a kiosk badge that only admins assign (`PUT`/`DELETE /v1/people/:id/badge`,
  unique per organization; a PIN reset never changes it). Profile and emergency-contact load failures are shown explicitly. Does not
  implement every target profile tab.

- **Organization chart** (`/people/org-chart`): Reporting hierarchy; each card lists the secondary
  memberships active today as dotted lines to the lead of the department, project or area
  (`ORG-007`).

- **Time off** (`/time-off`): Balances, ledger history and requests, with cancellation where
  permitted.

- **Request time off** (`/time-off/request`): Leave request form; coverage and schedule
  configuration can block submission.

- **Approvals** (`/approvals`): Pending leave requests and time corrections the viewer may decide,
  with comments and stale-request feedback.

- **Team absence calendar** (`/time-off/calendar`): Calendar view with scope-aware leave type
  visibility.

- **Time** (`/time`): Clock controls and a month-by-month timesheet. A schedule must be configured
  for calculated totals. A closed month (TIM-004) shows its frozen totals and the time entries
  recorded after closing; administrators close ended months and reopen one employee's month with a
  reason. Holidays of the employee's location and approved leave expect no hours (half on a half
  day). Each day names what needs review: a missing clock-out, a clock-out without a clock-in, or
  short rest before the day (TIM-005).

- **Corrections** (`/time/corrections`): Time correction request interface. A correction cannot
  record a time in the future (beyond the clock tolerance); it is refused on submission and on
  approval.

- **Time export** (`/time/export`): Official working-time record (TIM-006) for a date range
  (default: current month) in a chosen document language (ca/es/en): preview on screen, or download
  as CSV or PDF. Each export shows its export id and SHA-256 hash to match against the audit log.
  Admins and auditors can also export the whole organization; roles that may read others' records
  pick from employees they may export. The API enforces scope; 400/403/404/409 errors are shown as
  specific messages. Employee scope needs a configured schedule for every day. See
  `docs/guides/time-exports.md`.

- **Shifts** (`/time/shifts`): Roster and shift-swap interface. Loading failures are reported with a
  retry action; roster generation and swap failures are shown to the user. After a roster
  generation or a swap approval, the page lists the TIM-005 working-time warnings (minimum rest,
  maximum daily, weekly or annual hours, from the organization's working-time limits) the change
  produced; they never block it.

- **Kiosk** (`/kiosk`): Shared-device clock interface with identifier (id, badge or email, each an
  exact match; an identifier matching more than one employee is refused) and PIN. A dedicated
  `kiosk` account (invited by an admin with an end date, no employee record) can open this screen
  and register punches and nothing else; failed PIN attempts count per employee. In Settings →
  Kiosk accounts, admins invite devices, change access dates, revoke access immediately, and
  cancel pending invitations. Revocation signs the device out and invalidates pending invitations.
  The organization’s maximum inspector access period also limits kiosk access dates (TIM-010).

- **Documents** (`/documents`): Document list, upload, acknowledgement, templates and bulk payslip
  actions where permitted. Administrators can upload a replacement and retrieve prior versions from
  version history.

- **Onboarding** (`/onboarding`): Checklist instances and task completion, plus CSV employee import.
  Administrators assign an existing onboarding or offboarding template from the employee profile
  using the employee’s start or end date. Create templates through the API.

- **Reports** (`/reports`): Administrators can run headcount and HR summary reports for a date range
  and download the monthly gestoría export as CSV or XLSX. Headcount supports department, project
  and area breakouts with FTE (`ORG-007`). The summary includes turnover, absence and overtime.

- **Settings** (`/settings`): Links to available configuration pages.

- **Departments** (`/settings/departments`): Add departments and configure a minimum team-presence
  percentage.

- **Locations** (`/settings/locations`): Create legal entities and locations, edit a location's name, city, region and IANA time zone (audited; Canary Islands default to `Atlantic/Canary`); holiday configuration
  actions.

- **Custom fields** (`/settings/custom-fields`): Manage custom employee-field definitions.

- **Schedules** (`/settings/time`): Assign an explicitly configured schedule to an employee. A
  schedule from a later date replaces the current open-ended one from that day; past schedules and
  closed months are never rewritten.

- **Working-time limits** (`/settings/working-time`): Administrators set the organization's
  minimum rest between workdays, maximum ordinary hours a day and a week, and whether the weekly
  maximum is checked every ISO week or as an annual average (ET art. 34.1). Defaults are the
  Spanish statutory values (12 h, 9 h, 40 h, every week). Roster warnings use them; they only warn,
  never block. Changes are audited (`organization.working_time_updated`). TIM-005.

- **Leave policies** (`/settings/leave-policies`): Administrators review configured policies and
  adjust proration and carry-over settings.

- **Retention** (`/settings/retention`): Administrators review the latest reporting counts and
  change reporting periods where enforcement is off. Enforcement controls are managed separately.

- **Security** (`/settings/security`): The account's active sessions, each with an end button, and
  "Sign out of other sessions" (AUTH-002, `DELETE /v1/auth/sessions`, every session but this one).
  Organization security settings, two-factor controls and what
  leads of departments, projects and areas see of their members (ORG-007). "Require 2FA for all
  members" (AUTH-003) is enforced by the API: a member without TOTP, auditors included, gets `403
TWO_FACTOR_ENROLMENT_REQUIRED` everywhere except `GET /v1/me`, 2FA setup, sign-out, listing and
  ending their own sessions (one or all others), listing and revoking their own personal access tokens, and the public
  sign-in and recovery routes (an exact list; the SSO configuration stays closed), and the web app
  shows only this page, with a notice, until 2FA is on. Their personal access tokens are refused and they cannot create new ones. Kiosk device
  accounts are exempt. Only an admin who has 2FA can switch the setting on
  (`409 TWO_FACTOR_REQUIRED_TO_ENFORCE`).

- **Inspector access** (`/settings/auditors`): Admins invite auditors (read-only inspectors) with
  the last day of access (organization time zone), extend or revoke their access, cancel pending
  auditor invitations, and set the organization's maximum access period (default 90 days). Auditors
  are not employees: accepting an auditor invitation creates no employee record, and employee
  records that older invitations created for auditors are left out of time exports and the export
  picker. TIM-008.

- **SSO** (`/settings/sso`): SSO configuration interface. **Business edition** (`ee/`, `LIC-003`):
  without a licence granting `sso` the API answers `403 LICENSE_REQUIRED` and the page shows a
  notice. The page shows the redirect URI the API sends. People sign in with "Sign in with Company
  SSO" on the sign-in page; only existing members are signed in (no account is created), and local
  2FA still applies after the identity provider. `/sso/complete` finishes the sign-in. "Require SSO"
  is enforced per membership with admin + 2FA break-glass ([guide](guides/sso-enforcement.md)).

- **API tokens** (`/settings/tokens`): API-token management interface.

- **Webhooks** (`/settings/webhooks`): Admins register HTTPS endpoints, choose events
  (employee created, updated or terminated; leave requested, approved or rejected; time clocked;
  document uploaded), rotate the signing secret, disable or delete an endpoint, and send a test
  ping. The worker delivers each event as a signed `POST` (HMAC-SHA256, delivery id header for
  deduplication), retries failures with exponential backoff for about two hours (8 tries), and
  "Last delivery" shows the status of the latest real or test request. Payloads carry ids only,
  no personal details ([guide](guides/webhooks.md)). ADM-006.

Root (`/`) and localized root (`/[locale]`) routes provide entry or redirect
behavior rather than additional product screens. Notifications are available
through the application shell rather than a dedicated notification-center route.

## API and domain capabilities

The API exposes additional building blocks that are not necessarily complete
end-to-end web workflows. See `apps/api/src/routes/` and the generated OpenAPI
document for request and response details.

- **Accounts and organization:** Sign-in/out, TOTP setup and verification, invitations, SSO
  configuration, setup, organization, legal entities, locations, departments and custom fields. The
  full account, session and organization administration screens specified in the PRD are not all
  present. Password reset (AUTH-001) sends its email only when SMTP and `APP_URL` are configured;
  accounts without a password (single sign-on only) or with an unverified email get no reset email.
  Email verification (AUTH-001): the setup wizard admin starts unverified and is emailed a 24-hour,
  single-use link that is confirmed with the account password; signed-in users can ask for a new
  one; invitation acceptance verifies the address. Unverified users keep full access and see a
  banner with a button to send a new link; the banner says so when the server cannot send email. The
  link opens a page that confirms the address with the account password.

- **People:** Employee list/create/update, profile, termination, sensitive-field reveal, reporting
  hierarchy, emergency contacts, self-service, PIN and CSV import. Profile screens do not expose all
  employment-history and offboarding workflows in the target inventory.

- **Groups and memberships:** `ORG-003/007`: `/org/groups` (list, create, update and archive teams,
  projects and areas; teams have an optional department and lead) and `/employees/{id}/memberships`
  (list, add, update, end secondary memberships in departments and groups, with dates and an
  optional allocation that warns above 100%). A primary department is required when an employee is
  created, invited or imported, and on any edit of an employee stored without one (ADR 0008 decision
  13). Changing the primary to a department held as a secondary ends that secondary the day before.
  An ended membership keeps its dates; its end reason is a coarse code (`project_ended`,
  `reassigned`, `other`, or `primary_changed` set by the API), never free text. The directory's
  department filter matches the primary department or a membership active today
  (`membership=primary` for the primary only), adds a group filter and lists each person's active
  memberships; the team calendar filters by department or group, counting memberships that overlap
  the absence. Admins manage memberships in the profile's "Other memberships" section (add, change
  dates or allocation, end; overlaps are refused and over-allocation is a warning) and groups under
  Settings, "Teams, projects and areas" (create, edit, archive). Leave requests also check every
  secondary department active on each day: its blackouts apply, and its coverage policy applies when
  it has one (a secondary without a policy is skipped); team size and absences count primary and
  secondary members. Leads of a department, project or area get read access to its members per the
  organization's `secondaryLeadVisibility` setting (`PATCH /settings/security`, audited; `off`,
  `calendar` by default, or `profile`): `calendar` keeps the masked team calendar everyone sees,
  `profile` also opens members' profiles limited to directory fields; never write, approval or
  sensitive fields (ADR 0008). Admins change the setting on Settings > Security. With `profile`, a
  lead also reads the member's memberships, without role labels or end reasons. Department documents
  reach active secondary members.

- **Leave:** Leave types, balances, requests, decisions, cancellations, adjustments, blackouts,
  delegations, holidays, team absences and ICS feed (signed-in download, or a private subscription
  URL per user for calendar apps: created, replaced and revoked on the team calendar page, stored
  hashed, audited, approved absences only, each shown as "Away", no public holidays; `LEA-009`).
  Leave types can count calendar days, refuse half days or skip approval (`LEA-001`). A configured
  coverage percentage is required on the primary department; secondary departments with a policy
  are checked too and blackouts apply across all of them (`ORG-007`); half-day coverage can be
  unverifiable. Leave policy settings and the Approvals inbox have dedicated screens.

- **Working time:** Clock events, current status, timesheets, time exports, corrections, schedules,
  kiosk clocking, time bank, monthly timesheet closures and shift/roster endpoints. Timesheets and
  exports apply referenced corrections and split closed sessions at local midnight in the employee
  location time zone, falling back to the organization time zone. Invalid correction references fail
  calculation; schedule rules must be explicitly configured. Do not treat the export as a verified
  inspection or compliance pack. Closing an ended month (TIM-004, admin-only `time.period.close`)
  snapshots each employee's totals; the timesheet of a closed month flags time events recorded after
  the close and never blocks corrections. Reopening requires a reason; closes and reopens are
  audited.

- **Documents and checklists:** Document upload/download/deletion, acknowledgements, bulk payslip
  processing, document templates, checklist templates, checklist instances and task updates.
  Department audiences include active secondary members (`ORG-007`). The web app includes document
  version history. The broader company-document, template-management, new-hire and offboarding
  workflows remain partial.

- **Notifications and administration:** Notification read state, audit retrieval, data-subject
  export (with memberships, `ORG-007`), tokens, webhooks and organization security endpoints.
  Retention settings expose reporting periods and the latest run. A complete audit console,
  data-request lifecycle, and delivery log UI remain open.

- **Reports:** Administrator sessions can request headcount, HR summary and monthly gestoría
  exports. Headcount and summary fail closed for incomplete or multiple employment periods. The
  summary (`RPT-001`) reports turnover by leaver group, absence rate from approved leave by coarse
  category and by department (departments below `REPORT_MIN_GROUP_SIZE`, default 5, suppressed) and
  overtime as each employee's net balance against the schedule after holidays and absences; it is
  capped at 50,000 employee-days. The gestoría API exports CSV or XLSX with column mapping and
  decrypts DNI/NIE only when that column is selected. `groupBy` (`department`, `group`) adds
  headcount and FTE per department, project or area on the end date; on the `membership` basis rows
  overlap (`ORG-007`). No payroll is calculated.

## Not yet represented by dedicated screens

The supplied screen inventory includes further work beyond the routes above,
including session listing and revocation; a complete profile and
job-history workflow; expanded holiday
calendar administration; team-time and scoped auditor views; company documents;
checklist template and pre-account new-hire flows; scheduled reporting;
privacy, data-request and audit administration; global search; and
platform administration. Backend pieces may exist for some of these; they should
not be treated as finished workflows without checking their implementation and
tests.

## Verification and product limits

- Automated checks do not establish that all screens, permissions and failure
  states are complete. Consult the redesign plan for remaining release gates.
- Time and leave policy values require real organization configuration. No
  assumed eight-hour workday or default department coverage is used for these
  calculations.
- Research supplied for the redesign is secondary research, not completed
  primary usability validation. Legal status and compliance claims require
  independent review.
- Approvals (LEA-004, TIM-003, TIM-005): nobody approves or rejects their own
  leave request, time correction or shift swap (as requester or as target),
  administrators included; the API answers 403
  with code `SELF_APPROVAL_FORBIDDEN`. One exception, for leave only (#36):
  built-in roles do not separate Owner and HR Admin (both are `admin`), so an
  organization can have a single admin whom nobody else can approve. When no
  other member who can sign in holds `leave.request.approve` over that
  person (another admin, or their manager) and no active LEA-008 delegate
  covers them, an organization-wide approver may approve (never reject) their
  own leave request. A non-empty reason is required (400
  `SELF_APPROVAL_REASON_REQUIRED` without one). The approval is audited as
  `leave.request.self_approve` with ids only. Cancelling a request keeps its
  decision reason; who cancelled is in the `leave.request.cancel` audit entry. Expired memberships and
  terminated employees do not count as other approvers. Time corrections and
  shift swaps have no exception. The kiosk-device role ships (migration 0076,
  Settings > Kiosk accounts); a separate HR Admin role is still only proposed in
  `docs/adr/0005-hr-and-kiosk-roles.md`.
  A request is decided once: deciding a leave request or time correction that
  is no longer pending (another approver got there first, a double click, a
  stale screen) answers 409 `ALREADY_DECIDED` and changes nothing. The row is
  locked while it is decided, so two simultaneous approvals cannot both pass.
  Cancelling a request that is already rejected or cancelled answers 409
  `INVALID_REQUEST_STATE`; the row is locked the same way, so two cancellations
  cannot both append a reversal. Error responses carry fixed texts, never
  internal error messages (an invalid date range is 400 `INVALID_DATES`).
  An approver's comment is kept on approvals as well as rejections.
  `GET /v1/approvals/pending` lists the pending leave requests and time
  corrections the caller may decide, using the same checks as the decide
  endpoints: managers get their direct reports, admins everyone else, and an
  active LEA-008 delegate gets the absent manager's team's leave (never time
  corrections). Employees without a delegation and auditors get empty lists.
  The caller's own leave appears only under the exception above, flagged
  `selfApproval: true`; the page then offers Approve only and asks for a
  reason.
  Oldest submission first, at most 200 of each (`truncated` flags more).
  In the web app this is the **Approvals** page (`/approvals`), in the
  Organization nav group with the pending count as a badge. Approving takes an
  optional comment; the page asks for one (at least 5 characters) to reject,
  so the employee learns why. The API itself keeps the reason optional. A
  request decided elsewhere meanwhile (403, 404 or 409) is dropped from the
  list with a notice. New-request notifications link there.
- Payslips (DOC-003): opened by the employee and by administrators (standing
  in for Owner/HR Admin until a Payroll role exists, ADM-001); not by managers
  or auditors. Every download is audited with ids only (ADM-002).
- Document deletion (DOC-001) is soft: the document disappears from lists,
  downloads and acknowledgements, while its rows and stored files are kept
  until retention enforcement purges them. Document purging is not enabled
  yet (issue #191): the daily retention report counts soft-deleted documents
  past the 30-day grace (holding back contracts and payslips under 4 years
  old) and deletes nothing.
