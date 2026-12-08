# Roadmap

This roadmap groups work by outcome rather than by a release already shipped.
The project is at version `0.1.0`; milestone labels in the original plan are
not release tags. [Current status](docs/status.md) records the verified
snapshot and release gaps, [functionality](docs/functionality.md) describes
what exists, and [PRD.md](PRD.md) remains the requirements target. The
[issue tracker](https://github.com/miquelsolaa/librehr/issues) is the live
source for work and decisions.

## Before a production release

1. **Privacy, retention and data-subject rights (ADM-004/005).** Obtain counsel
   review of the proposed retention periods and leave carry-over rules. Finish
   former-employee anonymisation, time-event retention and document purging
   under the applicable holds and safeguards
   ([#194](https://github.com/miquelsolaa/librehr/issues/194),
   [#192](https://github.com/miquelsolaa/librehr/issues/192),
   [#191](https://github.com/miquelsolaa/librehr/issues/191),
   [#133](https://github.com/miquelsolaa/librehr/issues/133)). Complete the
   data-subject erasure workflow and its SSO break-glass guard
   ([#219](https://github.com/miquelsolaa/librehr/issues/219)). Audit-log
   purge has separate instance and organization opt-ins; the other categories
   above remain report-only. See [COMPLIANCE.md](COMPLIANCE.md).
2. **Security and operations.** Review open security findings, deployment
   settings, key rotation and recovery for the target installation. Validate
   backups and restores, incident procedures, upgrade and release steps, and
   capacity for the intended workload. The authorization route inventory is
   covered by matrices, but a passing inventory does not establish security
   completeness. [Security policy](SECURITY.md) ·
   [Backup and restore](docs/guides/backup-restore.md) ·
   [Release guide](docs/guides/releasing.md)
3. **Accessibility and usability.** Extend keyboard, screen-reader, mobile,
   role and locale validation across workflows. Automated Playwright and axe
   checks cover selected paths; independent assessment and physical-device PWA
   testing are not established by those checks.
4. **Product completeness and evidence.** Review the remaining screens and
   workflows in the [functionality inventory](docs/functionality.md), record
   performance and release evidence, and resolve or explicitly accept gaps.
   Do not present an implemented route as proof that its entire PRD
   requirement has passed.

## Current implementation

The repository contains working foundations and substantial parts of the
people, leave, time-tracking, documents, lifecycle, reports, and administration
modules. These correspond broadly to the original M0–M5 themes. They include
an approvals inbox, leave-policy settings, reports and gestoría exports,
versioned documents, offline clock-event replay, TOTP and Business OIDC SSO.
Each has qualifications in the [functionality inventory](docs/functionality.md)
and the appropriate [guide](docs/index.md#product-guides).

Capabilities developed under later planning labels, including the organization
chart, kiosk, inspector access, time bank, shift roster, webhooks, and document
acknowledgements, do not mean that a v1.1 release was published or that the
whole product is complete. Legal-compliance functionality belongs in
Community; OIDC SSO is a licensed Business feature.

## Later work and decisions

- **AUTH-006:** passkeys / WebAuthn.
- **ONB-003:** candidate pre-boarding intake.
- **NOT-003:** web push. The PRD calls it P1 while the previous roadmap called
  it P2; maintainers need to resolve the release priority.
- **RPT-003:** scheduled report digests.
- Payroll-provider connectors and other planned Business integrations.
- A statutory whistleblowing channel, in Community if implemented.
- Business operations: replace the placeholder production licence public key
  through an offline key ceremony, and decide on trademark registration,
  managed Cloud and the partner programme. See [editions](docs/editions.md).
- Maintainability: split oversized allowlisted files
  ([#218](https://github.com/miquelsolaa/librehr/issues/218)).

Prioritize data safety and legal obligations first, then employee daily tasks,
admin workflows, and optional extensions. No item is a release promise solely
because it appears here.
