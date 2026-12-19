# Current project status

This page is a snapshot of the repository on 8 December 2026, after commit
`37f3ca9`. The source code and current issues take precedence as the project
changes. It is an engineering status, not a legal opinion, security
certification, or release approval.

## Release and verification

- The repository version is `0.1.0` until `pnpm release:prepare` sets the
  release version. v1.0 is in release-candidate hardening (December 2026) and
  is not tagged yet.
- At `37f3ca9`, `pnpm verify` passed locally on the same source tree. GitHub CI
  on that commit passed the Community build without `ee/`, the production
  Compose smoke test, real-API E2E, and verification including Playwright.
  [CI run](https://github.com/miquelsolaa/librehr/actions/runs/47931813742)
- The authenticated route-inventory backlog is zero. Public routes remain
  explicitly exempt where a session-based role matrix does not apply. This is
  coverage evidence, not proof that all permissions or vulnerabilities have
  been found. See [testing authorization](guides/testing-authorization.md).
- Automated tests and internal reviews do not replace independent security,
  accessibility, usability, or legal review. Screen-reader and physical-device
  coverage is not established by the automated checks above.

## Implemented capabilities

The [functionality inventory](functionality.md) describes the screens, APIs,
permissions, and limitations in detail. It covers people and organization,
leave, time tracking and exports, documents and onboarding, reports, and
administration. Monthly gestoría CSV/XLSX and headcount/HR-summary endpoints
are implemented; they have input-data and size limits and are not payroll
calculation. [Gestoría exports](guides/gestoria-exports.md) ·
[Working-time exports](guides/time-exports.md)

Offline clocking requires prior online preparation and a recent status. Events
stay on the device until replay under a valid session for the same account;
physical-device installed-app behavior still needs verification. See the
[English user guide](user/en.md#record-your-working-time).

## Open release and operational work

- **Retention and erasure:** retention defaults and leave carry-over rules are
  pending counsel review. Time-event purging, former-employee anonymisation,
  and soft-deleted document purging remain open: [#192](https://github.com/miquelsolaa/librehr/issues/192),
  [#194](https://github.com/miquelsolaa/librehr/issues/194),
  [#191](https://github.com/miquelsolaa/librehr/issues/191), and
  [#133](https://github.com/miquelsolaa/librehr/issues/133). See
  [COMPLIANCE.md](../COMPLIANCE.md) for enforcement switches, floors, and
  current limits. Do not treat a retention report as proof that records were
  purged.
- **Data-subject requests and SSO:** data-subject export exists; the full
  erasure workflow and its last break-glass administrator guard remain open
  under [#219](https://github.com/miquelsolaa/librehr/issues/219).
- **Independent assessment:** security, legal/compliance, accessibility and
  usability decisions need appropriate human evidence. An internal test run
  cannot itself establish independent review or counsel sign-off.
- **Instance keys:** every envelope key must be base64 of 32 bytes; the
  passphrase derivation behind [CodeQL alert #11](https://github.com/miquelsolaa/librehr/security/code-scanning/11)
  was removed before any release. Key rotation re-encrypts stored secrets and
  document files with `crypto-rewrap`; see
  [self-hosting](guides/self-hosting.md#rotating-the-encryption-key).
- **Release operations:** review current configuration, recovery and restore
  evidence, the changelog and open issues before cutting a release. The
  [release guide](guides/releasing.md) documents the mechanics; it is not a
  production-readiness decision.

[Open issues](https://github.com/miquelsolaa/librehr/issues) and
[open pull requests](https://github.com/miquelsolaa/librehr/pulls) are the
live tracker. [ROADMAP.md](../ROADMAP.md) groups the remaining product work.
