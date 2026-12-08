# LibreHR documentation

Choose a starting point below. The [current status](status.md) is a dated
snapshot; the [functionality inventory](functionality.md) records implemented
screens and known limitations. The [PRD](../PRD.md) is the target, not a
statement that every requirement has shipped.

## Start here

- [Project overview and local quick start](../README.md)
- [Current status, verification and release gaps](status.md)
- [Functionality and screen inventory](functionality.md)
- [Roadmap and open priorities](../ROADMAP.md)
- [Screenshot gallery](screenshots.md) — fictional development data; captures
  may not reflect the latest interface

## User guides

- [Català](user/ca.md) · [Español](user/es.md) · [English](user/en.md)
- [Monthly gestoría exports](guides/gestoria-exports.md)
- [Working-time exports and inspector access](guides/time-exports.md)
- [Leave accrual and carry-over](guides/leave-accrual.md)
- [Schedules and coverage](guides/schedules-and-coverage.md)
- [Employment history API](guides/employment-history.md)

## Deploy and operate

- [Self-hosting and production configuration](guides/self-hosting.md)
- [Backup and restore](guides/backup-restore.md)
- [Upgrading](guides/upgrading.md)
- [Job scheduler](guides/job-scheduler.md)
- [Single sign-on and break-glass recovery](guides/sso-enforcement.md)
- [Incident and breach response](compliance/breach-runbook.md)
- [Release process for maintainers](guides/releasing.md)

## Build and contribute

- [Local development and verification](guides/development.md)
- [Contributing](../CONTRIBUTING.md) · [Review checklist](../REVIEW.md)
- [Architecture](../ARCHITECTURE.md) · [Design guidelines](../DESIGN.md)
- [Testing authorization and tenant isolation](guides/testing-authorization.md)
- [Security rules for migrations](security/migrations.md)
- [Translations](guides/translations.md) · [Adding holiday calendars](guides/adding-a-holiday-calendar.md)
- [Code of conduct](../CODE_OF_CONDUCT.md) · [Security reporting](../SECURITY.md)

## Privacy, compliance and licensing

- [Compliance policy and current retention safeguards](../COMPLIANCE.md)
- [Record of processing activities template](compliance/ropa-template.md)
- [Data protection impact assessment template](compliance/dpia-template.md)
- [Compliance changelog](compliance/changelog.md)
- [Leave carry-over questions for counsel](compliance/et-38-3-carryover-questions.md)
- [Clean-room policy](../CLEANROOM.md)
- [Editions](editions.md) · [Contributor licence agreement](../CLA.md) ·
  [Trademark policy](../TRADEMARKS.md) · [Enterprise licence](../ee/LICENSE)

## Product guides

The user and operational guides above are grouped by audience; this section
collects the domain guides for direct reference:

[Employment history](guides/employment-history.md) ·
[Gestoría exports](guides/gestoria-exports.md) ·
[Leave accrual](guides/leave-accrual.md) ·
[Schedules and coverage](guides/schedules-and-coverage.md) ·
[Time exports](guides/time-exports.md)

## Decisions and historical plans

Architecture decision records describe decisions and their context at the
time; amendments and current implementation may supersede details:

1. [Technology stack](adr/0001-tech-stack.md)
2. [Initial dependencies](adr/0002-initial-dependencies.md)
3. [Multi-tenancy and RLS](adr/0003-multi-tenancy-rls.md)
4. [Open-core licensing](adr/0004-open-core-licensing.md)
5. [Proposed HR admin and kiosk roles](adr/0005-hr-and-kiosk-roles.md)
6. [Periodic worker jobs](adr/0006-job-scheduling.md)
7. [Cloud early-access and pricing decision](adr/0007-cloud-early-access-and-pricing.md)
8. [Employee memberships](adr/0008-employee-memberships.md)
9. [Background time exports](adr/0009-background-time-exports.md)

[Redesign audit and plan](plans/2026-11-04-app-redesign-audit-plan.md) ·
[P1 implementation plan](plans/p1-roadmap-implementation-plan.md) ·
[Personas](../PERSONA.md) · [UX research](../UX_RESEARCH.md) ·
[Brand assets](brand.md)
