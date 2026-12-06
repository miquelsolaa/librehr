# Data Breach Response Runbook (GDPR Art. 33 & 34)

## 1. Overview and 72-Hour Mandate

Under GDPR Article 33, the controller must notify the competent supervisory authority without undue delay and, where feasible, within 72 hours of becoming aware of a personal data breach, unless the breach is unlikely to risk individuals' rights and freedoms. If notification is delayed, record the reasons. A processor must notify the controller without undue delay.

If the breach presents a **high risk**, affected individuals must also be notified without undue delay (Art. 34).

---

## 2. Incident Response Team & Responsibilities

- **Incident Commander (Lead):** Coordinates technical investigation and containment.
- **Data Protection Officer (DPO):** Assesses risk to data subjects, drafts legal notifications, liaises with authorities.
- **Lead DevOps / Backend Engineer:** Isolates compromised infrastructure, pulls audit logs, analyzes blast radius.
- **Legal & Communications Officer:** Prepares internal and external notifications.

---

## 3. Step-by-Step Response Timeline

```
[ Hour 0 - Discovery ]
       │
       ▼
[ Hour 0 to 4: Containment & Triage ]
  • Isolate affected containers / services.
  • Invalidate active sessions and revoke affected personal access tokens separately.
  • Close existing database connections and rotate database credentials before restoring access.
  • Identify affected tenant(s) and data classes involved.
       │
       ▼
[ Hour 4 to 24: Forensic Analysis & Assessment ]
  • Query the tenant-scoped audit log for recorded sensitive reveals and exports.
  • Estimate affected people and data classes, and record evidence gaps.
  • If high risk is likely, notify affected people without undue delay.
  • DPO conducts risk severity assessment using ENISA methodology.
       │
       ▼
[ Hour 24 to 72: Authority Notification ]
  • When notification is required, submit it without undue delay to the competent authority.
  • Provide information in phases where necessary and record reasons for any delay.
  • Form includes: Nature of breach, categories and approx. number of data subjects, likely consequences, measures taken or proposed.
       │
       ▼
[ Remediation and follow-up ]
  • Continue notifications and update affected people as facts become clear.
  • Publish root cause analysis (RCA) and implement architectural safeguards.
```

---

## 4. LibreHR Forensic Investigation Queries

In the event of suspected unauthorized access, run the following queries under an isolated forensic database session:

```sql
-- Identify recorded sensitive reveals and subject exports in the incident window
-- These actions do not cover all possible database reads.
SELECT * FROM audit_log
WHERE organization_id = :org_id
  AND resource_type = 'employee'
  AND action IN ('employee.reveal_sensitive', 'employee.dsr_export')
  AND created_at >= :window_start
  AND created_at < :window_end
ORDER BY created_at ASC;

-- Inspect chain positions by employee. Run the audit.verify-chain worker job
-- to validate signatures and anchors.
SELECT * FROM time_events WHERE organization_id = :org_id ORDER BY employee_id, seq;
```

Account recovery resets the password and invalidates sessions. It does not revoke personal access tokens. Revoke each affected token through its owner's authenticated token-management flow and verify that it is rejected before restoring public access.
