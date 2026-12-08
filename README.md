![LibreHR — Open-Source HRIS for European SMBs](docs/images/banner.png)

# LibreHR

LibreHR is a self-hostable human resources information system for European small and medium-sized organizations, starting with Spain and Catalonia. The Community edition is open source under AGPL-3.0-or-later; the optional Business edition lives in [`ee/`](ee/README.md).

The project is under active development. **Do not assume it is ready for production or legally compliant simply because a feature is present.** See [current status and release gaps](docs/status.md), [functionality and limitations](docs/functionality.md), and [compliance](COMPLIANCE.md).

## What is available

- **People and organization:** directory, profiles, departments, teams, projects, locations, and memberships.
- **Time off and working time:** requests, approvals, balances, schedules, clocking, corrections, timesheets, and exports. Prepared devices can queue clock actions offline for replay after reconnection.
- **Documents and onboarding:** encrypted document storage, version history, payslips, acknowledgements, and checklists.
- **Reports and administration:** headcount and HR summaries, monthly gestoría CSV/XLSX exports, invitations, audit records, API tokens, webhooks, and time-limited inspector access.
- **Languages and deployment:** Catalan, Spanish, and English; a self-hosted web app, API, worker, and PostgreSQL database.

These are implemented capabilities, not a claim that every workflow or legal requirement is complete. Reports have data-quality and size limits; time calculations depend on configured schedules and employment data. See the [functionality inventory](docs/functionality.md), [gestoría guide](docs/guides/gestoria-exports.md), and [working-time export guide](docs/guides/time-exports.md).

![LibreHR home screen with fictional development data](docs/images/screens/home.png)

[View the screenshot gallery](docs/screenshots.md) · [Browse documentation](docs/index.md) · [Read the roadmap](ROADMAP.md)

## Choose where to start

| I want to…                             | Start here                                                                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Use LibreHR                            | [User guide: Català](docs/user/ca.md) · [Español](docs/user/es.md) · [English](docs/user/en.md)                                           |
| Evaluate current capabilities and gaps | [Current status](docs/status.md) · [Functionality inventory](docs/functionality.md)                                                       |
| Operate an instance                    | [Self-hosting](docs/guides/self-hosting.md) · [Backup and restore](docs/guides/backup-restore.md) · [Upgrading](docs/guides/upgrading.md) |
| Develop or contribute                  | [Local development](docs/guides/development.md) · [Contributing](CONTRIBUTING.md) · [Architecture](ARCHITECTURE.md)                       |
| Review privacy and security            | [Compliance](COMPLIANCE.md) · [Security policy](SECURITY.md) · [Incident runbook](docs/compliance/breach-runbook.md)                      |
| Understand editions                    | [Editions](docs/editions.md) · [Business edition](ee/README.md)                                                                           |

## Local development

You need Node.js 22 or later, Corepack with the repository-pinned pnpm version, and Docker Compose for the development database and mail service. The development stack also starts MinIO for optional S3-compatible storage.

```sh
git clone https://github.com/miquelsolaa/librehr.git
cd librehr
corepack enable
pnpm install
cp .env.example .env
pnpm infra:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

The web app is at `http://localhost:3000`, the API at `http://localhost:3001`, the OpenAPI document at `http://localhost:3001/v1/openapi.json`, and Mailpit at `http://localhost:8025`. The seed provides fictional development accounts; see the [development guide](docs/guides/development.md). Development defaults and credentials must not be used in production; follow the [self-hosting guide](docs/guides/self-hosting.md) for deployment.

Run `pnpm verify` before declaring a change complete. It checks environment examples, types, lint, unit and integration tests, translations, and builds. Browser tests are separate: `pnpm test:e2e` and `pnpm test:e2e:real`. Integration tests require Docker or the configured test database. Run `pnpm doctor` for environment diagnostics.

## Project structure

```text
apps/
  web/          Next.js web app
  api/          HTTP API and authorization
  worker/       Background jobs
packages/
  core/         Domain logic
  db/           Database schema, migrations, and repositories
  contracts/    Shared API schemas and types
  time-export/  Official working-time export builder
  ui/           Shared UI components
  i18n/         Translations
  emails/       Email templates
  config/       Shared configuration
  testing/      Test utilities and fixtures
infra/          Deployment, Compose, and operational scripts
docs/           Guides, decisions, and project status
ee/             Business edition
```

[Architecture](ARCHITECTURE.md) describes the package boundaries and database roles.

## Contributing and security

Read [CONTRIBUTING.md](CONTRIBUTING.md), [CLEANROOM.md](CLEANROOM.md), and the [code of conduct](CODE_OF_CONDUCT.md). Contributions require a DCO sign-off and the contributor licence agreement. For security reports, use [SECURITY.md](SECURITY.md); do not disclose vulnerabilities in public issues.

## Licence

Community code is [AGPL-3.0-or-later](LICENSE). Business code in `ee/` uses the [LibreHR Enterprise License](ee/LICENSE). See [editions and licensing](docs/editions.md), the [CLA](CLA.md), and [trademark policy](TRADEMARKS.md).
