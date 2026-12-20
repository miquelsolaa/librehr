# Local Development Guide

## Prerequisites

- Node.js >= 22.0.0
- Corepack enabled; the repository pins pnpm in the root `package.json`
- Docker & Docker Compose (optional, for local Postgres and Mailpit; the dev compose also starts MinIO, used only when you set `STORAGE_DRIVER=s3`)

## Getting Started

1. **Install dependencies:**

   ```bash
   pnpm install
   ```

2. **Copy the development environment:**

   ```bash
   cp .env.example .env
   ```

   These defaults are for local development only.

3. **Start developer infra (Postgres, Mailpit, and MinIO for optional S3 storage):**

   ```bash
   pnpm infra:up
   ```

4. **Migrate and seed database:**

   ```bash
   pnpm db:migrate
   pnpm db:seed
   ```

5. **Start all dev servers:**
   ```bash
   pnpm dev
   ```
   - Web application: `http://localhost:3000`
   - REST API: `http://localhost:3001`
   - OpenAPI Docs: `http://localhost:3001/v1/openapi.json`
   - Mailpit Web UI: `http://localhost:8025`

## Verification Pipeline

Before committing any changes, run:

```bash
pnpm verify
```

This checks environment example consistency, types, lint, unit and integration tests, i18n key consistency, and production builds across the workspace. CI sets `NEXT_TELEMETRY_DISABLED=1`, `TURBO_TELEMETRY_DISABLED=1` and `DO_NOT_TRACK=1` so builds send no usage telemetry to the Next.js or Turborepo vendors; export the same three variables in your shell profile to do the same locally (`turbo.json` passes them through to every task). Playwright is separate (`pnpm test:e2e` or `pnpm test:e2e:real`). Integration tests need Docker or a configured test database.

The fictional development seed uses `admin@librehr.local`, `manager@librehr.local`, and `employee@librehr.local` with the development-only password `Password123!`. Never use these credentials in production.

Authorization and tenant-isolation tests follow
[Testing authorization](testing-authorization.md). A new `/v1` route needs
an authorization matrix suite, or the route inventory test fails.

## End-to-end tests against the real API

To try the first directory render locally, run the web app with
`INTERNAL_API_URL=http://localhost:3001`. The real-API browser suite sets the
internal origin to its test API and checks the directory with JavaScript
disabled for authorized, denied and signed-out sessions.

`pnpm test:e2e` runs the main Playwright suite, which mocks the API. A second, smaller suite in `apps/web/e2e/real/` uses the real stack: the built web app (`next start` on port 3000) and the API (port 3001) against Postgres and Mailpit, with nothing mocked. It covers the first-run setup wizard (ORG-001) and sign-in (AUTH-001) in `setup-sign-in.spec.ts`, then the core journey in `core-journey.spec.ts`: an employee invited through the Mailpit email clocks in and out (TIM-001) and requests leave, and the admin approves it (LEA-004). The journey runs as a Playwright project that depends on the setup project, so the wizard always sees an empty database first. CI runs both in the `e2e-real` job.

Before each run, the suite **drops and recreates the database schema** and applies the migrations without the dev seed, because the setup wizard only runs on an empty instance. It refuses to start unless you set `E2E_ALLOW_DB_RESET=1`.

```bash
pnpm infra:up
pnpm turbo run build --filter=web   # leave NEXT_PUBLIC_API_URL unset
E2E_ALLOW_DB_RESET=1 pnpm test:e2e:real
```

By default this wipes your local dev database, so run `pnpm db:reset` afterwards to get the seed data back. To keep your dev data, point the suite at a throwaway Postgres (initialised with `infra/postgres/init/00-roles.sh`) and Mailpit instead:

| Variable                     | Default                                                                |
| ---------------------------- | ---------------------------------------------------------------------- |
| `E2E_DATABASE_URL`           | `postgres://librehr_app:librehr_dev_password@localhost:5432/librehr`   |
| `E2E_DATABASE_MIGRATION_URL` | `postgres://librehr_owner:librehr_dev_password@localhost:5432/librehr` |
| `E2E_SMTP_PORT`              | `1025`                                                                 |
| `E2E_MAILPIT_URL`            | `http://127.0.0.1:8025`                                                |
| `PLAYWRIGHT_WEB_PORT`        | `3000`                                                                 |

The suite starts its own API and web servers and fails if ports 3000 or 3001 are already in use, so stop `pnpm dev` first. Traces of failed tests are saved under `apps/web/e2e/real/test-results/`.
