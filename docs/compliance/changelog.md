# Compliance and Legal Changelog

Historical entries record what was understood at the time and are not legal sign-off. For current safeguards and pending decisions, see [COMPLIANCE.md](../../COMPLIANCE.md) and [project status](../status.md).

All legal and regulatory revisions affecting LibreHR are tracked here.

## [2026-12-18] - Audit log integrity, inspector access logging and retention floor (`ADM-002`, `ADM-005`, `TIM-008`)

- **Retention floor:** the `audit_log` purge never deletes `time.*` (exports, export downloads, corrections) or `inspector.*` entries younger than 4 years (1461 days), whatever period the organization configured, so an issued working-time export and an inspector's access stay traceable as long as the records themselves (ET art. 34.9). The newest `audit.chain_verified` entry is kept like `time.chain_verified`. Purged entries leave their chain links, so the chain still verifies.
- **Inspector access logging (`TIM-008`):** auditor reads of the time bank, the corrections list, the shift roster, shift swaps and the audit log now write `inspector.*` entries (ids, period, filters and counts only), like timesheet reads.
- **Audit-log chain checked daily (`ADM-002`):** the `audit.verify-chain` job verifies each organization's audit-log chain and shows the result to admins and auditors; verification no longer takes the organization's write lock.
- **Data minimisation:** time-correction decisions and checklist instantiation log ids and flags, not reasons or titles; admin employee edits log the names of the changed fields (never values); the DSR export lists audit entries about the person's timesheet, time bank, documents, corrections, checklists and swaps.

## [2026-12-18] - ROPA and DPIA templates match LibreHR 1.0

- **Retention stated as it is:** the templates no longer claim automated deletion after 4-5 years. They say that every retention category except the audit log is report only, that time records are kept at least 4 years and never purged in 1.0, and give the default reporting periods (pending counsel) and the short-lived data that is purged automatically.
- **Security measures corrected:** WebAuthn (never implemented) is replaced by TOTP two-factor authentication; salary tier is removed from the data categories; the pre-filled "deemed compliant" conclusion and risk ratings are replaced by fields for the controller.
- **Missing processing added:** documents and payslips, shift planning, kiosk clocking, accounts and audit logs, notifications and webhook receivers (listed as recipients), and emergency contacts as data subjects.

## [2026-12-18] - Complete data-subject access export (`ADM-004`, GDPR art. 15)

- **Every personal-data table is exported:** `GET /v1/employees/:id/dsr-export` now also returns the login account and role, personal access tokens (names, scopes and dates), SSO identities, invitations, leave policy assignments, schedules, shift assignments and swaps, time bank records, monthly timesheet closures, approval delegations, departments and groups the person leads, and document acknowledgements. Documents list every stored version, not only the latest, and no longer carry storage keys or uploader ids.
- **Drift guard:** each table column that identifies a person is classified as exported or deliberately excluded with a reason (`packages/db/src/repositories/dsr-coverage.ts`); a test fails when a migration adds one without a decision.
- **Deliberately excluded:** single-use credential tokens, other people's ids when they acted on the person's records (approvers, uploaders, actors), the time-record hash chain head, sessions (global to the account across organizations), and the notice email and webhook delivery outboxes (transient queues the API may only insert into). Where another person is involved (shift swaps, delegations), only the subject's role is exported.
- **Format:** the export is JSON metadata. Document files are downloaded separately through the documents API.

## [2026-12-04] - Audit log retention enforcement (`ADM-005`, #193)

- **First retention delete path, off by default:** the daily `retention.enforce` job can delete `audit_log` entries older than the organization's `audit_log` period (default 1095 days, still **pending confirmation by counsel**). It does so only when the instance sets `RETENTION_ENFORCEMENT_ENABLED=true` **and** the organization switched enforcement on for `audit_log` (`retention_policies.enforcement_enabled`, migration 0053). Both default to off, so upgrading changes nothing; no default period changed.
- **What is kept:** the newest `retention.run` and `time.chain_verified` entries are never purged, whatever their age, because later runs read them (the time-record chain verifier compares against its last recorded heads).
- **Accountability:** each run that enforces writes its `retention.run` entry with `enforced: true` and the number of entries deleted (counts only, no personal data), in the same transaction as the delete.
- **Append-only guarantees kept:** the runtime roles still hold no DELETE on `audit_log`. The delete runs through a `SECURITY DEFINER` function executable only by the worker role, which re-checks the organization's switch and period in the database and refuses a cutoff inside the period.
- **Not changed:** time records, leave records and documents remain report-only (issues #192, #194, #191).

## [2026-11-27] - Background working-time exports (`TIM-006`, issue #38)

- **Asynchronous export path (`TIM-006`):** organization exports above the synchronous cap of 50,000 employee-days, up to 500,000, are queued (`POST /v1/time/exports`) and built by the worker with the same builder, so the document and its SHA-256 hash match the synchronous export for the same data. Each build writes the same ADM-002 `time.export` audit entry, marked `delivery: "async"`.
- **New retention default:** the stored export file can be downloaded for 7 days (`TIME_EXPORT_FILE_TTL_HOURS`, 1-720 hours) and is then deleted. Only this download copy expires: the `time_exports` record (id, period, requester, hash) and the audit entries are kept for at least 4 years, like the working-time records themselves (Real Decreto-ley 8/2019, `TIM-007`).
- **Access logging (`TIM-008`):** only the requester can download an export, and only while they still hold organization-wide `time.record.read` (a lapsed auditor window ends access); every download writes a `time.export.download` audit entry with the export id, format and hash only.
- **Storage and encryption stance:** the file is stored in the database (`time_export_files`) under row-level security, readable only through the requester's download, and is not encrypted at the application level: it holds names and working times but no special-category data, the same data the database already holds. Operators should encrypt the database disk and backups. Failed or stalled exports notify the requester and store nothing.

## [2026-11-26] - Email verification and auth link retention (`AUTH-001`)

- **Email verification (`AUTH-001`):** Accounts confirm their email address with a single-use link (24 h by default) plus the account password, so whoever receives a link sent to a mistyped address cannot confirm it. Password reset links go only to confirmed addresses. Each confirmation writes an `auth.email_verified` audit entry with ids only.
- **Login email changes (`AUTH-001`, #185)** require a session and the current password to request a link, then a session of the same account to confirm it. The old address receives a notice. Confirmation revokes sessions and personal access tokens and records `auth.email_changed` in each membership organization with IDs only.

- **Retention (`ADM-005` pending):** Rows of `email_verification_tokens` (which hold the address a link was sent to) and `password_reset_tokens` are kept 30 days. Until ADM-005 ships, the API deletes older rows whenever a new link is requested. See `COMPLIANCE.md` section 5.

## [2026-11-26] - Retention categories and the time-records floor (`ADM-005`, #32)

- **Retention configuration per organization:** `retention_policies` (migration 0042, RLS) holds an optional period per data category (`time_records`, `leave_records`, `audit_log`, `deleted_documents`, `statutory_documents`, `notifications`, `invitations`); a missing row means the default in `packages/core/src/retention`. The defaults are listed in `COMPLIANCE.md` section 5.
- **Defaults pending counsel:** the default periods are the maintainers' recommendation and are **not yet confirmed by counsel**. Counsel's sign-off will be recorded here as its own dated entry before any period is used as a basis for deletion.
- **Time-records floor (Estatuto de los Trabajadores art. 34.9):** working-time records must be kept four years, so `time_records` cannot be configured below 1461 days. The floor is a database CHECK, not only an application rule.
- **Nothing is deleted:** this change stores configuration and counts eligible records only. No tenant-scoped record is deleted or anonymised.
- **Daily dry-run report (`retention.run` audit action):** the `retention.enforce` worker job runs daily per organization, counts the records past each period in the organization's time zone and writes one `retention.run` audit entry holding dates and counts only (no names, titles or file names). `statutory_documents` is reported as a hold (`heldBack`), never as eligible.
- **Instance-wide sweep of password reset links:** the new `retention.sweep-global` job deletes `password_reset_tokens` rows older than 30 days (the retention documented with migration 0040) once per UTC day. This is the only deletion that runs; nothing tenant-scoped is deleted yet.

## [2026-11-26] - Vacation carry-over: pending legal review of ET art. 38.3

- **Carry-over enforcement confirmation (`LEA-002`, #133):** no rule or default changes. Turning `carryover_enforced` on in Settings > Leave policies now needs an explicit acknowledgement, and enforced policies show a "pending legal review" notice. The questions for labour counsel (protected situations, time limits, retroactive recognition, CJEU employer diligence, cap legality, termination, data protection) are in `docs/compliance/et-38-3-carryover-questions.md`.

## [2026-11-02] - Milestone M5: Integrations, Token Security & Hash Chain Verification

- **Token Security & Scoping (`ADM-006`):** Personal Access Tokens (PATs) use high-entropy prefixing (`lhr_`), one-way SHA-256 storage, and strict scope verification, preventing credential leakage in compliance with ISO/IEC 27001 access control requirements.
- **Continuous Tamper-Evidence Verification (`TIM-002`):** Automated background worker job runs cryptographic hash chain integrity audits across all historical time tracking events to detect and flag anomalies for Labour Inspection compliance.
- **Gestoría Payroll Data Minimization (`RPT-002`):** Gestoría export strictly contains aggregated working days, statutory leaves, and overtime, omitting unauthorized personal and special category data.
- **iCalendar Anonymization (`LEA-009`):** The iCalendar feed masks leave types per viewer as the team calendar does. It contains approved absences only, no public holidays. (Corrected in December 2026: an earlier version of this entry claimed statutory holidays. Secret subscription URLs, which always show absences as "Away", came later.)

## [2026-11-02] - Milestone M4: Documents, Payslips & GDPR Subject Access Requests

- **GDPR Article 15 (Right of Access / DSR):** Implemented automated Data Subject Request export (`GET /v1/employees/:id/dsr-export`) of personal data, contracts, time records and leave ledgers. _Corrected 2026-12-18: the export is JSON metadata, not a zip archive, document files are downloaded separately, and several categories were only added on 2026-12-18 (see that entry)._
- **Confidential Document Storage (`DOC-001`):** Applied fine-grained tenant and user ACLs to document repository with envelope-encrypted storage references.
- **Spanish Payslip Distribution (`DOC-004`):** Bulk distribution parses and verifies NIF/NIE before delivering individual payslips, preventing cross-employee data exposure.

## [2026-11-02] - Milestone M3: Registro de Jornada & Labour Inspection Safeguards

- **Real Decreto-ley 8/2019 Compliance (`TIM-001` - `TIM-006`):** Immutable daily working time registration, non-destructive correction workflows with mandatory justifications, and official four-year retention inspection reports.
- **Anti-Surveillance & Digital Disconnection:** Banned continuous keystroke logging, screen monitoring, or automated GPS tracking in strict adherence to Article 88 LOPDGDD (Right to Digital Disconnection).

## [2026-11-01] - Milestone M2: Statutory Leave & Holiday Calendars

- **Estatuto de los Trabajadores Alignment (`LEA-001` - `LEA-006`):** Integrated non-deductible statutory leaves (permisos retribuidos: matrimonio, fallecimiento, mudanza) and regional Spanish holiday calendars (Catalonia, Madrid, Andalusia, Valencia, Basque Country, Galicia, Balearic Islands).
- **Append-Only Leave Ledger (`LEA-002`):** Complete traceability of leave balances preventing silent mutations or undocumented deductions.

## [2026-11-01] - Milestone M1: Role-Based Authorization & Setup

- **Principle of Least Privilege (`AUTH-002`):** Multi-tiered role separation (admin, HR manager, team manager, employee) strictly restricting access to employee data.
- **Data Minimization:** Restricted employee profiles to necessary employment attributes; medical diagnoses strictly prohibited.

## [2026-11-01] - Milestone M0 Baseline

- **GDPR / LOPDGDD:** Established strict multi-tenant Row-Level Security, AES-256-GCM envelope encryption for sensitive attributes, and structured audit logging.
- **Registro de Jornada (Spanish Working-Time Law):** Implemented append-only `time_events` with SHA-256 hash chaining, immutable event records, and 4-year retention compliance.
- **Biometric Ban:** Audited authentication architecture to ban all biometric processing in alignment with AEPD 2023 Guidelines.
- **Labor Health Diagnoses:** Implemented prohibition against storing medical reasons; restricted to coarse absence classifications.
