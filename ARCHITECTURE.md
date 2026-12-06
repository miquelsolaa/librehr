# ARCHITECTURE.md

Technical blueprint for LibreHR. Decisions and trade-offs are recorded in `docs/adr/`. If code and this document diverge, fix one of them in the same PR.

## 1. Goals that shape the architecture

Self-hostable with minimal moving parts · tenant isolation by construction · correctness of dates/leave/time · auditability · contributor-friendly · boring, widely-known technology.

## 2. System overview

```
                      +-------------------+
 Browser / PWA  --->  |   apps/web        |  Next.js (App Router), RSC + client islands
                      +---------+---------+
                                | typed client (generated from contracts/OpenAPI)
                                v
                      +-------------------+        +------------------+
                      |   apps/api        | -----> |  Object storage  |  (local FS or S3)
                      |   Hono REST       |        +------------------+
                      |   authn/authz     |
                      +----+---------+----+        +------------------+
                           |         |       ----> |  SMTP server     |
                           v         v             +------------------+
              +----------------+   +----------------+
              | packages/core  |   | packages/db    |  Drizzle + SQL migrations + RLS
              | pure domain    |   +--------+-------+
              +----------------+            |
                                            v
                                   +------------------+
                                   |   PostgreSQL     |  data + job queue (pg-boss) + RLS
                                   +--------+---------+
                                            ^
                                   +--------+---------+
                                   |  apps/worker     |  emails, accruals, reminders, exports, retention
                                   +------------------+
```

Only Postgres is stateful besides object storage. No Redis, no message broker, no search engine in v1.0.

## 3. Components

### 3.1 apps/web (Next.js)

- App Router; server components fetch data through the typed API client with the user's session; client components only for interactivity (forms, calendars, clock widget).
- i18n with `next-intl` (locale in URL prefix `/ca`, `/es`, `/en`); per-user locale preference overrides.
- PWA: manifest, service worker for offline shell and queued clock events (see 7.3), web push (later).
- No business rules in the web app. It formats, validates for UX (shared Zod), and calls the API.
- Security headers via middleware: CSP (no inline scripts, nonces), HSTS, frame-ancestors none, referrer-policy, permissions-policy.

### 3.2 apps/api (Hono)

- Routes grouped by module: `/v1/auth`, `/v1/org`, `/v1/employees`, `/v1/leave`, `/v1/time`, `/v1/documents`, `/v1/onboarding`, `/v1/admin`, `/v1/reports`.
- Request pipeline: request-id -> logger -> security headers -> body size limit -> session/token auth -> API-wide rate limit -> tenant context -> permission+scope policy -> validation (Zod) -> handler -> response schema -> problem+json error mapper.
- Rate limiting has two layers. The API-wide ceiling (`middleware/global-rate-limit.ts`) runs right after session/token auth so it can count a signed-in request against its user, from any address, and an anonymous one against its client address; it is an in-process fixed window per replica (no database write, so it and the exempt `/healthz` and `/readyz` keep working when Postgres is down), configured by `API_RATE_LIMIT_USER_PER_MIN` and `API_RATE_LIMIT_IP_PER_MIN` (0 = off). Per-route limiters on sensitive or expensive routes (sign-in, invitations, uploads, exports) use the shared Postgres `rate_limit_buckets` store, so every replica draws on one budget. Both answer `429` problem+json with code `RATE_LIMIT_EXCEEDED` and `Retry-After`.
- Handlers are thin: parse, authorize, call a **service** (use case) that orchestrates `core` + `db`, return DTO.
- OpenAPI generated from route contracts; served at `/v1/openapi.json` and rendered in docs.
- Auth library: Better Auth (self-hosted, DB-backed sessions, organizations, 2FA, OIDC) behind our own `AuthPort` interface so it can be swapped.

### 3.3 apps/worker (pg-boss)

Queues: `email.send`, `leave.accrue` (monthly per org time zone, opt-in; `scheduler.tick` enqueues the periodic jobs, see `docs/guides/job-scheduler.md`), `leave.expire-carryover`, `time.close-day` (detect missing clock-outs), `reminders.*`, `time.export` (TIM-006 background organization exports; `time.export.dispatch` moves queued `time_exports` rows to it every minute and `time.export.cleanup` deletes expired files hourly), `retention.enforce`, `documents.scan`, `audit.verify-chain`.
Jobs are idempotent (idempotency key = natural key + date), retried with exponential backoff, and visible via an admin "Jobs" page (read-only).

### 3.4 packages/core (domain)

Pure TypeScript, no I/O, injected `Clock`. Modules: `calendar` (working days, holidays, half days), `leave` (accrual, ledger, balance, validation, overlap), `time` (events fold into sessions, rest/overtime rules, timesheets), `schedule`, `retention`. 100% unit-testable; property-based tests for invariants (balance equals sum of ledger; no overlapping sessions; accrual monotonic).

### 3.5 packages/db

Drizzle schema (`schema/*.ts`), SQL migrations (generated + hand-edited for RLS/triggers), RLS policy definitions, seed scripts, and repositories that **require a transaction-scoped tenant context** (type-level: repository functions take `Tx`, obtained only via `withTenant(ctx, fn)`).

### 3.5a packages/time-export

The TIM-006 official time-export builder (`buildOfficialExport`, the paged chain check, per-employee collection and the period timesheet loader), shared by the API's synchronous export and the worker's background job (issue #38) so both produce the same document and hash. Depends on `core` and `db` only; takes a tenant transaction and a zone resolver, never an HTTP context. Authorization, caps, auditing and delivery stay with the caller.

### 3.6 packages/contracts

Zod schemas for all requests/responses/events, error codes, and permission names. Generates OpenAPI and the typed client (`pnpm contracts:generate`). Breaking changes require a version bump of the affected route.

## 4. Multi-tenancy and RLS

- Shared database, shared schema. Every tenant table: `organization_id uuid not null`, indexed, part of composite FKs where relevant.
- `ALTER TABLE ... ENABLE ROW LEVEL SECURITY; FORCE ROW LEVEL SECURITY;` Policies: `USING (organization_id = current_setting('app.current_org')::uuid)` and same `WITH CHECK`.
- The application connects as a non-superuser role without `BYPASSRLS`. Migrations run with a separate owner role.
- `withTenant({ orgId, userId, role }, fn)` opens a transaction and executes `SET LOCAL app.current_org = ...; SET LOCAL app.current_user = ...`.
- Worker jobs carry `orgId` in their payload and use the same `withTenant`. Cross-org maintenance jobs iterate organizations explicitly.
- Instance super-admin operates on a separate `platform` schema (organizations list, plans, health) and has no policy access to tenant tables.
- Tests: for every table, a generated test asserts that org A cannot select/insert/update/delete org B rows.
- Every tenant table is listed in `TENANT_TABLES` (`packages/db/src/rls/helpers.ts`), and `rls-isolation.int.test.ts` checks that each one has RLS enabled and forced. `rls-catalog.int.test.ts` fails when a public table with an `organization_id` column is neither in `TENANT_TABLES` nor in `RLS_EXEMPT` (which needs a written reason), so a new table cannot ship without RLS unnoticed.

## 5. Authentication and authorization

- Sessions: HTTP-only, Secure, SameSite=Lax cookies; rotation on privilege change; device list and revocation. Personal access tokens for API (hashed, scoped, expiring).
- **Login email change (AUTH-001, #185).** An interactive session and the current password can request a change via `POST /v1/me/email`. The mail adapter sends an hour-long confirmation link to the new address and a link-free notice to the old address. The token goes in the URL fragment. Opening the page only shows a prompt. Confirmation sends the token in a POST from an active session of the same account. The separate global token store keeps a SHA-256 token hash and a fingerprint that invalidates the link when the email or password changes. A shared IP and user limiter and a database cap of three links per hour protect the request path. Confirmation locks the account before the token, uses the database's unique email constraint, and atomically updates the verified login address, spends links, revokes sessions and personal access tokens, and audits each membership with IDs only. The API role can execute the fixed-search-path issue and confirmation functions and has no direct access to the token table. The worker inherits that role. Its daily sweep uses an expiry-only function that returns a deletion count. Employee contact details and SSO issuer/subject links are separate from the login address. Password session issuance checks the verified address under the account lock. Token issuance takes the same lock and rechecks the initiating session before creating the token. Pending password 2FA challenges carry a keyed proof of the verified address. SSO sign-in still resolves the linked provider subject and keeps the selected organization through its challenge.

- RBAC with scopes: permission strings like `leave.request.approve`, with scope `self | reports | department | location | organization`. Roles are bundles of (permission, scope).
- Policy functions live in `apps/api/src/policies/*` and are unit-tested; handlers call `can(ctx, permission, resource)`; list queries apply scope filters in SQL, not after fetching.
- Sensitive-field access requires explicit permission and writes an audit entry.

## 6. Data model (overview)

Naming: snake_case tables/columns, plural table names, `id uuid` (UUIDv7), `created_at/updated_at timestamptz`, `deleted_at` for soft delete where retention requires.

Platform: `organizations`, `legal_entities`, `locations`.
Identity: `users` (auth identity), `sessions`, `memberships` (user<->org with role), `invitations`, `api_tokens`, `rate_limit_buckets` (global, HMAC-keyed rate-limit and lockout counters shared by API replicas), `sso_login_requests` (single-use OIDC sign-in state, Business SSO; RLS forced, no runtime-role grants, reached only through the `librehr_auth_sso_begin/consume/resolve_user` functions) and `sso_identities` (tenant, identity provider subject linked to a member).
People: `employees` (person record; `department_id` is the primary department, `manager_id` the reporting line, plus `location_id`), `employments` (period rows: job title, type, weekly hours, encrypted salary, start/end; no department, manager or location), `departments`, `org_groups` (teams, projects and areas; a team can be linked to a department and lead), `employee_memberships` (secondary departments and groups with validity dates, ADR 0008), `custom_field_defs`, `custom_field_values`, `emergency_contacts`.
Leave: `leave_types`, `leave_policies`, `leave_policy_assignments`, `holiday_calendars`, `holidays`, `leave_requests` (status machine), `leave_request_days` (materialized per-day rows incl. half days), `leave_ledger` (append-only: accrual/usage/adjustment/carryover/expiry, with `source_ref`).
Time: `schedules` (+ `schedule_rules`), `time_events` (append-only: `clock_in|clock_out|break_start|break_end|correction`, `employee_id`, `occurred_at`, `recorded_at`, `source`, `actor_id`, `ref_event_id`, `reason`, `prev_hash`, `hash`), `time_correction_requests`, `time_exports` (TIM-006 background exports: outbox for the worker and record of what was issued; the stored file expires, the row is kept), `timesheet_closures`.
Documents: `documents`, `document_versions`, `document_folders`, `document_audiences`, `document_acknowledgements`.
Lifecycle: `checklist_templates`, `checklist_template_tasks`, `checklist_instances`, `checklist_tasks`.
Cross-cutting: `audit_log` (append-only, hash-chained per org), `notifications`, `notification_preferences`, `webhooks`, `webhook_deliveries`, `jobs` (pg-boss schema), `settings` (org-level JSONB with Zod-validated schema).

Key constraints:

- No overlapping active `employments` per employee (exclusion constraint with `daterange`).
- No overlapping approved `leave_requests` of the same employee for the same day (exclusion on `leave_request_days` unique key).
- `time_events` and `audit_log` are append-only: `REVOKE UPDATE, DELETE` from the app role plus a trigger raising on update/delete.
- Hash chain: `hash = sha256(prev_hash || canonical_json(event))`; verified by `audit.verify-chain` job and on export.

Encryption: sensitive columns (national id, IBAN, salary, 2FA and SSO client secrets) use application-level envelope encryption (`packages/db/src/crypto/envelope.ts`): AES-256-GCM with a fresh data key per value, wrapped by an instance key from the environment (`ENVELOPE_MASTER_KEY`, base64 of exactly 32 bytes). Each stored value names the id of the instance key that wrapped it (`ENVELOPE_KEY_ID`), so keys rotate: the active key encrypts, keys listed in `ENVELOPE_PREVIOUS_KEYS` only decrypt. Version 2 values also bind both ciphers to a context naming the column and row (AAD), so a value copied to another row or column does not decrypt (`packages/db/src/crypto/encrypted-columns.ts` defines the context of each encrypted column; uploaded document files do not have one yet); version 1 values (no AAD) stay readable. There are no per-organization data keys and no KMS integration.

## 7. Key flows

### 7.1 Leave request

1. Web posts `POST /v1/leave/requests` with dates + half-day flags.
2. API authorizes (`leave.request.create`, scope self), loads employee, policy, calendar, existing requests.
3. `core.leave.validateRequest` returns computed days, balance impact, conflicts, coverage warnings (pure).
4. API stores request `pending` + per-day rows, enqueues notifications.
5. Approver acts (`leave.request.approve`, scope reports/department). On approval the service writes ledger `usage` entries in the same transaction as the status change.
6. Cancellation writes compensating ledger entries; nothing is deleted.

### 7.2 Time tracking

Clock actions append `time_events` with server time. A session is derived by folding events (`core.time.foldSessions`). Missing clock-out detection runs daily and prompts a correction. Timesheets are computed on read and cached per closed period.

### 7.3 Offline clock events (PWA)

After a successful online clock status check for the signed-in account,
a service worker can open a public, localized clock screen when the installed
app launches offline or when the user opens Home or Time. The worker precaches
only the public clock screen and its assets, with credentials omitted.
Authenticated pages and API responses never enter the worker cache.

The local status contains the user ID, organization ID, clock state, and an
expiry 24 hours after the last verified status check. Signing out or changing
accounts clears the status. The clock uses the owner's pending actions to
show the resulting state. The IndexedDB queue keeps the device timestamp,
event type, and owner identifiers so pending actions survive closing the
browser. Returning online opens Time and uses the ordinary replay path, which
requires a valid server session for the queued account. Exact retries return
the stored event. The server records new direct punches only within the
configured clock window, and sends older punches through the correction approval
flow.

### 7.4 Exports

`GET /v1/time/export` builds exports up to 50,000 employee-days in the request. Larger organization exports (up to 500,000) go through `POST /v1/time/exports`, which only inserts a queued `time_exports` row (outbox); the worker's `time.export.dispatch` moves it to `time.export`, which builds the same document with `@librehr/time-export`, stores the file in the `time_export_files` table (RLS, deleted at expiry), writes the audit entry and notifies the requester in the app. Only the requester downloads it (`GET /v1/time/exports/:id/download`, permission re-checked, each download audited) until the file expires. See ADR 0009.

## 8. API conventions

- REST + JSON, versioned path `/v1`. Resource-oriented; verbs only for state transitions (`POST /leave/requests/{id}/approve`).
- Errors: RFC 9457 `application/problem+json` with `type`, `title`, `status`, `detail`, `code`, `traceId`, and field `errors[]` for validation.
- Pagination: cursor-based (`limit`, `cursor`), stable sort; total counts optional and cached.
- Idempotency: `Idempotency-Key` header on unsafe POSTs that create records.
- Filtering/sorting via explicit allow-listed query params; no arbitrary SQL-ish filters.
- Dates: `YYYY-MM-DD` for calendar dates, RFC 3339 UTC for instants. Money not used in v1.0.
- Webhooks: signed (HMAC-SHA256), retried with backoff, deliveries visible to admins.

## 9. Frontend structure (apps/web)

```
src/app/[locale]/(auth)/...        sign-in, accept-invite, reset
src/app/[locale]/(app)/...         authenticated shell
  home/ people/ time-off/ time/ documents/ onboarding/ reports/ settings/
src/features/<module>/             feature components, hooks, server actions wrappers
src/lib/                           api client, auth helpers, formatters
```

Feature code imports from `packages/ui`, `packages/contracts`, `packages/i18n`. Cross-feature imports go through public `index.ts`.

## 10. Observability

- Logging: pino JSON, request id, org id, user id (opaque), no PII; log level via env.
- Tracing/metrics: OpenTelemetry SDK optional; `/metrics` (Prometheus) behind a token; `/healthz` (liveness), `/readyz` (db + migrations + queue).
- Error reporting: pluggable interface; default is logs only. No third-party reporting without explicit config.

## 11. Deployment

- `infra/compose/docker-compose.yml` (production): `postgres`, `api`, `worker`, `web`, `caddy` (TLS reverse proxy).
- `infra/compose/docker-compose.dev.yml` (development only): `postgres`, `mailpit`, and `minio` (for trying the S3-compatible storage driver locally; the API uses it only with `STORAGE_DRIVER=s3`).
- Object storage: local filesystem (`STORAGE_DRIVER=local`, default) or an S3-compatible bucket (`STORAGE_DRIVER=s3`, `apps/api/src/adapters/storage-s3.ts`), both behind `StoragePort`; files are envelope-encrypted before either driver sees them.
- Single image build with multiple entrypoints or one image per app; non-root, read-only FS, healthchecks.
- Config via env validated at boot (Zod); secrets also accepted as `*_FILE`.
- Backups: `pg_dump`/WAL guidance + object storage sync; restore tested in CI nightly with a sample dataset.
- Upgrades: migrations run automatically on api start (opt-out) with advisory lock; release notes list required actions.
- Scale path: stateless web/api scale horizontally; worker concurrency by queue; Postgres vertical first, then read replicas for reports.

## 12. Security architecture (summary)

Defense in depth: validation at edges, RLS in DB, least-privilege DB roles, encrypted sensitive columns, signed/hashed audit and time records, strict CSP, dependency scanning (OSV/`pnpm audit`, Renovate), secret scanning, SAST (CodeQL), container scanning, SBOM (CycloneDX), reproducible builds, security.txt, coordinated disclosure policy.

## 13. Testing strategy

- Unit (Vitest): `core`, policies, formatters. Property-based (fast-check) for ledger/time invariants.
- Integration: API + real Postgres via Testcontainers; each test runs inside a tenant context; RLS isolation tests auto-generated per table.
- E2E: Playwright against composed stack with seeded data; accessibility via axe; mobile viewport project.
- Contract: OpenAPI diff check in CI to catch breaking changes.
- Performance: k6 smoke on list endpoints and clock-in; budget checks on web bundles.
- Migrations: CI applies from scratch and from the previous release snapshot.

## 14. Extensibility

Module boundaries (`leave`, `time`, `documents`...) are folders with explicit public exports. Future modules (expenses, recruiting, shifts) follow `/new-module`. Integrations use ports/adapters (`StoragePort`, `MailPort`, `AuthPort`, `ClockPort`).

### 14.1 Editions and extensions (ADR 0004)

- **Community** is everything outside `ee/` (AGPL-3.0-or-later). **Business** is `ee/` (LibreHR Enterprise License), a workspace package `@librehr/ee` that may import `core`, `db` and `contracts`.
- The API defines an `ApiExtension` interface (`apps/api/src/extensions/types.ts`): a name, the licence feature it needs, and a `register(app, deps)` function that mounts routes under `/v1`. `createApp` mounts extensions after core routes.
- Because `ee/` cannot import the API, `register` receives an `ExtensionContext` with everything an extension needs from it: the database, the auth guard, `publicApiUrl` and `appUrl`, `createError` (problem+json), `rateLimit(name, limit)` (buckets in the shared store, namespaced `ext.`), `oidcHttp` (the outbound SSRF guard with DNS pinning, no redirects, 10 s and 256 KB caps) and `completeSignIn` (opens a session pinned to the given organization through `createSession`, or returns a local 2FA challenge that keeps that organization). `ee/core/src/extension.ts` mirrors the type and must change with it.
- `apps/api/src/extensions/load.ts` is the only Community file that imports `@librehr/ee`, through a dynamic `import()`. If the package is missing, the instance runs as Community. Lint enforces the boundary.
- The licence key (`LIBREHR_LICENSE_KEY`) is an Ed25519-signed token, `base64url(payload).base64url(signature)`, verified offline against the public key in `ee/`. The result is a `LicenseState` (`edition`, `features`, `status`) exposed by `GET /v1/edition`.
- Business routes not covered by a valid licence answer `403` with `code: LICENSE_REQUIRED`. Database tables, repositories and contracts used by Business features stay in Community (single migration chain); only behaviour lives in `ee/`.
- The web app stays edition-agnostic: it reads `GET /v1/edition` and handles `LICENSE_REQUIRED`.
