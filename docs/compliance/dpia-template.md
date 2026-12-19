# Data Protection Impact Assessment (DPIA) Template

_(Article 35 GDPR - High-Risk Processing & Employee Monitoring)_

> Engineering guidance, **not legal advice**. This template describes what
> LibreHR 1.0 does, so a controller can carry out its own assessment. The
> severity, likelihood and residual-risk columns and the conclusion are yours
> to fill in: they depend on your deployment, configuration and
> organizational measures. Replace every `[bracketed]` value.

**System:** LibreHR Human Resources Information System, version [1.0.x]  
**Organization:** [Organization Name]  
**Lead Evaluator:** [DPO or Security Officer]  
**Date of Assessment:** [YYYY-MM-DD]

---

## 1. Description of the Processing

LibreHR processes personal and employment data of employees for personnel
records, leave, shift planning, documents (including payslips) and the legally
required working-time record (registro de jornada). See the Record of
Processing Activities template (`ropa-template.md`) for each activity's data,
recipients and retention.

### Scope and Boundaries

- **Employee monitoring:** LibreHR records clock-in, clock-out and break
  events (web, shared kiosk device, manual corrections). It does **not**
  collect geolocation, keystrokes, screenshots, webcam images or activity
  data.
- **No biometrics:** in line with the AEPD guidance on biometric attendance
  control (November 2023), LibreHR has no fingerprint or facial recognition.
  Users sign in with a password, optionally with TOTP two-factor
  authentication (which the organization can require) or SSO (Business
  edition). Kiosk clocking uses a PIN (stored as a salted hash) or a badge
  identifier.
- **Special-category data:** leave types are coarse (for example "sick
  leave"); there is no field for diagnoses. Free-text fields (leave notes,
  correction reasons, shift notes) could still receive health details if
  staff type them: [your instruction to staff].
- **Recipients outside the organization:** your SMTP provider for notice
  emails, the webhook receivers your administrators register (payloads carry
  ids and coarse facts, never names or contact data), and the Labour
  Inspectorate through the time-limited auditor role or exports. LibreHR
  sends nothing to the project and has no telemetry.

## 2. Assessment of Necessity and Proportionality

- **Working-time record:** required by Estatuto de los Trabajadores art. 34.9
  (RDL 8/2019). The data captured (time stamp, event type, source, who
  recorded or corrected it) is the minimum to meet the obligation and to make
  corrections traceable.
- **Tamper evidence:** time records are append-only; a correction is a new
  event referring to the original. Each event is HMAC-signed and chained to
  the previous one, and a verification job records the chain heads.
  `COMPLIANCE.md` section 3 explains what this does not protect against
  (someone holding both database owner rights and the chain key).
- **Access by scope:** managers see the records of the people they manage;
  HR roles see the organization; employees see their own records. [Describe
  any wider access you configure.]
- **Retention:** see section 3, risk "Retention beyond what is necessary".

## 3. Risks and Mitigation Measures

Fill in severity, likelihood and residual risk for your deployment.

| Risk                                                    | LibreHR measures in 1.0                                                                                                                                                                                                                                                                                                                                                                                                                             | Your measures | Severity | Likelihood | Residual risk |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- | ---------- | ------------- |
| Access to another organization's records (multi-tenant) | PostgreSQL Row-Level Security enabled and forced on every tenant table; each request runs in a transaction bound to one organization; integration tests for cross-tenant access.                                                                                                                                                                                                                                                                    | [ ]           | [ ]      | [ ]        | [ ]           |
| Exposure of identifiers (DNI/NIE, IBAN) and documents   | AES-256-GCM envelope encryption of DNI/NIE, IBAN, two-factor secrets and document files; fields masked in the interface and every reveal audited; key rotation with an operator re-encryption command.                                                                                                                                                                                                                                              | [ ]           | [ ]      | [ ]        | [ ]           |
| Account takeover                                        | scrypt password hashing; TOTP two-factor authentication, optionally required by the organization; rate limits and lockouts; sessions and access tokens revocable; time-limited auditor access.                                                                                                                                                                                                                                                      | [ ]           | [ ]      | [ ]        | [ ]           |
| Tampering with time records before an inspection        | Append-only events; corrections reference the original; HMAC hash chain with verification job; append-only audit log with its own hash chain.                                                                                                                                                                                                                                                                                                       | [ ]           | [ ]      | [ ]        | [ ]           |
| Retention beyond what is necessary                      | Per-category periods and a daily report (`retention.enforce`). **In 1.0 nothing is deleted automatically except, if both switches are turned on, audit log entries**: time records (kept at least 4 years and never purged), leave records, employee records and documents, soft-deleted ones included, stay until removed by other means. Short-lived data (reset links, notice emails, webhook deliveries, export files) is purged automatically. | [ ]           | [ ]      | [ ]        | [ ]           |
| Malicious files in uploaded documents                   | Optional scan with an operator-run ClamAV (`MALWARE_SCANNER=clamav`); without it, production refuses to start unless the operator acknowledges unscanned uploads.                                                                                                                                                                                                                                                                                   | [ ]           | [ ]      | [ ]        | [ ]           |
| Data sent to webhook receivers                          | Only administrators register receivers; HTTPS only, to public addresses; signed requests; payloads limited to ids and coarse facts.                                                                                                                                                                                                                                                                                                                 | [ ]           | [ ]      | [ ]        | [ ]           |
| Health details typed into free-text fields              | No diagnosis field; coarse leave types.                                                                                                                                                                                                                                                                                                                                                                                                             | [ ]           | [ ]      | [ ]        | [ ]           |

## 4. Data Subject Rights

Employees can see their own records in the app. Administrators can produce an
access export (GDPR art. 15/20) per employee as JSON
(`GET /v1/employees/:id/dsr-export`); document files are downloaded
separately. Full erasure workflows are not part of 1.0: [your procedure].

## 5. DPO Opinion and Decision

[Opinion of the DPO, residual risks accepted, conditions, whether prior
consultation with the AEPD (art. 36) is needed, and the review date.]
