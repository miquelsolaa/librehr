# Record of Processing Activities (ROPA) Template

_(Article 30 GDPR - General Data Protection Regulation)_

> Engineering guidance, **not legal advice**. This template describes what
> LibreHR 1.0 stores and does, so a controller can fill in its own record.
> Replace every `[bracketed]` value, delete what you do not use, and add
> processing you do outside LibreHR. Legal bases and periods must be confirmed
> with your counsel. Retention periods in LibreHR are **reported, not
> enforced**, unless you switch enforcement on (see "Retention in LibreHR"
> below).

**Controller:** [Organization Name]  
**DPO / Privacy Contact:** [dpo@company.com]  
**Last Updated:** [YYYY-MM-DD]  
**LibreHR version:** [1.0.x], self-hosted at [location / hosting provider]

---

## Retention in LibreHR (read before filling in the periods)

LibreHR has a retention configuration per organization (**Settings →
Retention**, `COMPLIANCE.md` section 5) and a daily `retention.enforce` job.
In 1.0:

- Every category is **report only** except the audit log: the job counts what
  is past its period and writes a `retention.run` audit entry, but deletes
  nothing.
- Audit log entries are deleted only when the instance sets
  `RETENTION_ENFORCEMENT_ENABLED=true` **and** the organization switched
  enforcement on for `audit_log`. Both are off by default.
- Time records are never deleted in 1.0; the database refuses a period below
  4 years. Leave records, documents (including soft-deleted ones), employee
  records and notifications are kept until you delete them by other means.
- Default reporting periods (pending confirmation by counsel): time records
  1461 days, leave records 1461 days after termination, audit log 1095 days,
  soft-deleted documents 30 days of grace (contracts and payslips held for
  1461 days from upload), in-app notifications 365 days, closed invitations
  90 days.

Short-lived data is removed automatically whatever the switches: password
reset links after 30 days, expired login email change links daily, sent or
expired notice emails (`NOTICE_EMAIL_TTL_HOURS`, default 72 hours), finished
webhook deliveries (`WEBHOOK_DELIVERY_RETENTION_DAYS`, default 7 days) and
background time export files (`TIME_EXPORT_FILE_TTL_HOURS`, default 7 days).
Sessions end when they expire or are revoked. Backups follow your own backup
policy: [period].

Write in each entry below the period **you** apply and how (LibreHR
enforcement, manual deletion, or none yet).

## 1. Employee management and personnel records

- **Purpose:** Administration of the employment relationship, organizational
  structure, onboarding and offboarding, preparation of data for payroll
  (LibreHR does not compute payroll).
- **Legal basis:** GDPR art. 6(1)(b) (contract), art. 6(1)(c) (legal
  obligation). [confirm]
- **Data subjects:** Current and former employees; people invited to the
  organization; **emergency contacts** of employees.
- **Personal data:** Name, preferred name, work email, phone, postal address,
  date of birth, DNI/NIE and IBAN (encrypted), job title, contract type,
  employment periods, department, location and manager, group memberships,
  custom field values defined by the organization, termination date and
  coarse termination reason, onboarding and offboarding checklist tasks.
  Emergency contacts: full name, relationship and phone numbers.
- **Recipients:** HR administrators, the employee's managers (scope-limited),
  [payroll advisors], [Social Security and tax authorities (TGSS, AEAT)],
  webhook receivers configured by the organization (see section 8).
- **Retention:** [Duration of employment + statutory periods; not enforced by
  LibreHR 1.0].
- **Measures:** see section 9.

## 2. Working-time records (registro de jornada)

- **Purpose:** Mandatory daily record of working hours (Estatuto de los
  Trabajadores art. 34.9, Real Decreto-ley 8/2019).
- **Legal basis:** GDPR art. 6(1)(c) (legal obligation).
- **Data subjects:** Employees.
- **Personal data:** Clock-in, clock-out and break events with time stamps,
  source (`web`, `kiosk`, `manual` correction, `import`), the person who
  recorded or corrected an event, correction requests with their reasons and
  decisions, work schedules, monthly timesheet closures and their totals,
  time bank (overtime) records, and working-time exports. No geolocation and
  no biometric data are collected.
- **Recipients:** The employee, their managers, HR, workers' representatives
  [if given access], the Labour and Social Security Inspectorate (auditor
  role with time-limited access, and exports).
- **Retention:** At least 4 years (art. 34.9 ET). LibreHR 1.0 never deletes
  time records. [Your period].

## 3. Leave and absence management

- **Purpose:** Vacation scheduling, leave balances and accruals, statutory
  and medical leave tracking.
- **Legal basis:** GDPR art. 6(1)(b) and (c); art. 9(2)(b) for sick leave
  (employment and social security law). [confirm]
- **Data subjects:** Employees.
- **Personal data:** Leave requests (dates, half days, leave type, notes,
  decision and its reason), balance ledger entries, leave policy
  assignments, approval delegations. Leave types are coarse (for example
  "sick leave"); LibreHR has no field for diagnoses, and the notes field must
  not be used for health details.
- **Recipients:** The employee, their managers and delegates, HR, [labour or
  Social Security authorities].
- **Retention:** [Your period]. Default reporting period 4 years after
  termination; not enforced by LibreHR 1.0.

## 4. Shift planning (rostering)

- **Purpose:** Planning shifts and handling shift swaps.
- **Legal basis:** GDPR art. 6(1)(b). [confirm]
- **Data subjects:** Employees.
- **Personal data:** Shift assignments with notes, shift swap requests with
  their reason and decision.
- **Recipients:** The employee, managers, HR.
- **Retention:** [Your period; not enforced by LibreHR 1.0].

## 5. Employee documents (contracts, payslips, certificates, policies)

- **Purpose:** Storing and distributing employment documents, payslip
  distribution, acknowledgement of company policies.
- **Legal basis:** GDPR art. 6(1)(b) and (c). [confirm]
- **Data subjects:** Employees.
- **Personal data:** Document files and every stored version, title,
  category, file name, upload date and uploader, acknowledgement dates.
  Payslips and contracts may contain salary and tax data.
- **Recipients:** The employee, HR, managers where the document's audience
  allows it.
- **Retention:** [Your period]. Deleted documents are hidden but kept,
  with their files, in 1.0; nothing is purged.
- **Measures:** Files are encrypted (AES-256-GCM envelope) before they reach
  storage. Optional malware scanning with an operator-run ClamAV
  (`MALWARE_SCANNER=clamav`); without it uploads are not scanned.

## 6. Kiosk clocking

- **Purpose:** Letting employees clock in and out on a shared device.
- **Legal basis:** GDPR art. 6(1)(c). [confirm]
- **Data subjects:** Employees who use the kiosk.
- **Personal data:** Kiosk PIN (salted hash), optional badge identifier,
  the resulting time events (section 2).
- **Recipients:** As section 2.
- **Retention:** PIN and badge until changed or the employee record is
  deleted.

## 7. Accounts, security and audit logs

- **Purpose:** Authentication, access control, security monitoring and
  accountability.
- **Legal basis:** GDPR art. 6(1)(c) and (f) (security of processing,
  art. 32). [confirm]
- **Data subjects:** Users (employees, administrators, auditors, kiosk
  device accounts).
- **Personal data:** Login email, name, password hash (scrypt), two-factor
  (TOTP) secret (encrypted), sessions (creation and expiry), personal access
  tokens (name, scopes, dates; the token is stored hashed), SSO identity
  links (Business edition), invitations, audit log entries (who did what and
  when, without names or free-text personal data), rate-limit counters
  (HMAC digests of IP addresses and account keys, kept for minutes).
- **Recipients:** Administrators with audit access, auditors.
- **Retention:** Audit log [your period; default reporting period 3 years,
  deletion only if enforcement is switched on]; the rest as in "Retention in
  LibreHR".

## 8. Notifications and integrations

- **Purpose:** Informing employees and managers about requests and
  decisions; feeding the organization's own systems.
- **Legal basis:** GDPR art. 6(1)(b) and (f). [confirm]
- **Data subjects:** Employees and users.
- **Personal data:** In-app notifications; notice emails (recipient address
  and content) queued for your SMTP server; webhook event payloads, which
  carry ids and coarse facts only (employee id, leave request id, termination
  date, clock event type and time, document id), never names or contact data.
- **Recipients:** Your SMTP provider [name]; the **webhook receivers** the
  organization registers under Settings → Webhooks [list each receiver and
  who operates it]. No data is sent to the LibreHR project, and there is no
  telemetry.
- **Retention:** In-app notifications [your period; default reporting period
  365 days]; notice emails and webhook deliveries as in "Retention in
  LibreHR". What receivers keep is governed by their own records.

## 9. Technical and organizational measures (art. 32)

What LibreHR 1.0 provides; add your own hosting, backup and organizational
measures:

- PostgreSQL Row-Level Security, enabled and forced, on every tenant table;
  each request runs in a transaction bound to one organization.
- Role-based access control with scopes (self, direct reports, department,
  organization); a time-limited auditor role; a kiosk device role.
- AES-256-GCM envelope encryption of DNI/NIE, IBAN, two-factor secrets, SSO
  client secrets, webhook signing secrets and document files; key rotation
  with an operator re-encryption command.
- Sensitive fields masked in the interface; revealing one is audited.
- Passwords hashed with scrypt; optional or organization-enforced TOTP
  two-factor authentication; optional SSO (Business edition).
- Append-only time records with an HMAC hash chain and verification job;
  append-only audit log with its own hash chain.
- No telemetry, no third-party assets loaded at runtime.
- [TLS termination, disk and backup encryption, backup period, access
  reviews, staff training].

## 10. International transfers

The default stack makes none. [List any transfer your hosting, SMTP provider,
object storage or webhook receivers involve, with its safeguard.]
