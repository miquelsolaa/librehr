# Upgrading LibreHR

All LibreHR database migrations are designed to be forward-only and safe to run on populated production databases. Most need no downtime; the sections below call out the ones that need the API stopped or a quiet window.

## Audit-log chain linked at commit and checked daily (migration 0080)

Migration 0080 is forward-only, rewrites no existing chain link and needs no downtime. Audit
entries are now linked to the organization's hash chain when their transaction commits, so a long
operation (such as closing a month for every employee) no longer holds up other audited writes,
and `librehr_verify_audit_chain()` no longer blocks writes while it runs. After upgrading:

- The daily `audit.verify-chain` job also verifies each organization's audit-log chain and records
  an `audit.chain_verified` entry; **Settings > Audit log** shows the result. Alert on worker log
  lines with `"msg":"audit log chain verification finished","status":"tampered"`.
- The `audit_log` retention purge keeps `time.*` and `inspector.*` entries for at least four
  years, whatever period is configured.
- If you created `librehr_worker` after migrating, run `infra/scripts/create-worker-role.sh` again
  (or `SELECT librehr_grant_worker_privileges()`) to grant it the new verification functions.

## SMTP now requires TLS in production (`SMTP_TLS`)

With `NODE_ENV=production`, the API and worker now refuse to send mail or SMTP credentials over
an unencrypted connection. Unless `SMTP_TLS` is set, port 465 uses implicit TLS and every other
port requires STARTTLS (TLS 1.2 or newer, certificate verified). Earlier releases upgraded only
when the relay offered STARTTLS and otherwise sent credentials and mail in plaintext.

Nothing changes for a relay that offers STARTTLS with a valid certificate (most providers on
port 587). Before upgrading, check yours:

- **A relay on the same host or a private network without TLS** (a local Postfix container, a
  LAN smarthost): set `SMTP_TLS=none` in `.env`. The bundled compose file passes it to the API and
  worker, and both log a warning at start.
- **A relay on port 465**: nothing to do (`implicit`).
- **A relay that offers no STARTTLS over the internet**: switch to its TLS port or another relay.

If the relay cannot be reached with TLS after the upgrade, invitations and password resets fail
with an error in the API log, `email.send` jobs fail and are retried, and notice emails log
`notice email delivery failed` with `errorCode` (for example `ETLS`) until they expire. The
transport also gives up sooner now: 10 seconds to connect or greet, 30 seconds of silence.

## Webhook event delivery (migration 0079)

Webhooks now deliver the events they subscribe to; before this release only the test ping was
sent. Migration 0079 adds `webhook_delivery_outbox`, a tenant-isolated table the API writes in the
same transaction as each event and the worker sends from. It is additive and needs no downtime.
After upgrading:

- **Set `WEBHOOK_SECRET_KEY` for the API and the worker** (same value, `openssl rand -base64 32`,
  different from `ENVELOPE_MASTER_KEY`; `WEBHOOK_SECRET_KEY_FILE` also works). It seals webhook
  signing secrets and nothing else, so the worker can sign deliveries without the envelope key.
  Both refuse to start in production without it. The bundled
  `infra/compose/docker-compose.yml` passes it to both; do not give the worker any `ENVELOPE_*`
  variable.
- **Allow outbound HTTPS from the worker** to your receivers if egress is filtered: event
  deliveries leave from the worker container, test pings still from the API.
- **Existing webhooks start receiving events** as soon as the new version runs. Disable any
  endpoint that is not ready to receive them before upgrading.
- `WEBHOOK_DELIVERY_RETENTION_DAYS` (worker, default 7) sets how long finished deliveries are kept.

Payloads, signature verification, retries and the delivery id header are described in
[webhooks.md](webhooks.md). If you created `librehr_worker` after migrating, run
`infra/scripts/create-worker-role.sh` again (or `SELECT librehr_grant_worker_privileges()`) to
restore its outbox grants.

## Production refuses unscanned uploads unless you say so (`MALWARE_SCAN_UNSCANNED_ACK`)

With `NODE_ENV=production` (the bundled compose file sets it) the API now refuses
to start when `MALWARE_SCANNER` is `none`, the default, unless
`MALWARE_SCAN_UNSCANNED_ACK=true` is also set. An instance that never set either
variable stops at the upgrade: the API exits with an environment error naming
`MALWARE_SCAN_UNSCANNED_ACK`, and `docker compose up` reports `api` unhealthy and
never starts `web`.

Before upgrading, choose one in `.env`:

- run a clamd and set `MALWARE_SCANNER=clamav` (see
  [Malware scan](self-hosting.md#malware-scan)), or
- set `MALWARE_SCAN_UNSCANNED_ACK=true` to keep accepting uploads unscanned, as
  earlier releases did. The compose file passes it to the API.

## Notice delivery and audit integrity (migrations 0077 and 0078)

Migration 0077 adds a tenant-isolated notice email outbox. The worker sends and retries
committed notices, removing delivered entries; messages that cannot be delivered expire
after `NOTICE_EMAIL_TTL_HOURS` (default 72 hours). Delivery is at least once, so a crash
after SMTP acceptance can produce a duplicate. See [notice email delivery](notice-email-delivery.md).

Migration 0078 establishes an audit-chain baseline for existing entries and links new
entries per organization. It takes a write-blocking table lock while backfilling existing
audit rows, so large installations should upgrade in a quiet window. The baseline cannot
establish whether older entries were altered before the upgrade; the chain also has no
independent external anchor. Authorized retention keeps hash-only links. Verification and
its limitations are described in [COMPLIANCE.md](../../COMPLIANCE.md).

## "Require 2FA" is now enforced

The organization setting "Require 2FA for all members" (Settings -> Security)
used to be stored without effect. From this release the API enforces it, with
no migration. In an organization that has it on, every member without
two-factor authentication, auditors included, can only set it up or sign out
after the upgrade: every other route answers `403` with code
`TWO_FACTOR_ENROLMENT_REQUIRED` and the web app opens the security page with
a notice. Their personal access tokens are refused until they set it up
(which then revokes them). Kiosk device accounts are not affected.

Before upgrading, check whether any organization has the setting on and warn
its members, or switch it off until they are ready. An admin who has 2FA can
switch it off at any time; an admin without it sets it up first, like everyone
else. Only an admin who has 2FA can switch it on (`409
TWO_FACTOR_REQUIRED_TO_ENFORCE`).

## Personal access tokens reach fewer routes

Token scopes are now an allow-list ([api-tokens.md](api-tokens.md)). Existing
tokens keep working for the routes on the list, with these changes:

- A `read` or `write` token no longer reaches administration. Creating,
  editing and terminating employees, memberships, organization structure,
  leave types, policies and adjustments, month closures, uploading or
  deleting documents, and the employee and official time exports now need
  the `admin` scope. Create a new token with `admin` for integrations that
  do this; scopes of an existing token cannot be changed.
- No token reaches retention settings, kiosk PINs, the kiosk, or document
  file downloads any more, whatever its scopes.
- A route that is not on the list answers `403` with code
  `TOKEN_SCOPE_INSUFFICIENT`.

Nothing is migrated and no token is revoked.

## Kiosk device role (migration 0076)

A new built-in role, `kiosk`, lets a shared clock-in tablet sign in with an
account that can only operate the kiosk
([self-hosting.md](self-hosting.md#kiosk-devices-shared-clock-in-tablet)).
Nothing changes for existing installs: administrators can still open the
kiosk with their own session. Moving each shared device to a kiosk account is
recommended.

Migration 0076 adds two `CHECK` constraints (a kiosk membership or invitation
always has an access end date). It is additive; it takes a brief exclusive
lock on `memberships` and `invitations`, like migration 0029.

Kiosk PIN lockouts are now counted per employee instead of per typed
identifier, so an employee is locked after five failed PINs in total, not
five per identifier.

## Runtime database role is checked at start-up

In production the API and the worker now refuse to start when `DATABASE_URL`
or `WORKER_DATABASE_URL` connects as a role that is a superuser or has
`BYPASSRLS`, whatever its name (before, only `librehr_owner`, `postgres` and
`POSTGRES_USER` were refused, by name). The bundled compose file already
connects as `librehr_app` and `librehr_worker` and is not affected. If the
API exits with this message, point the variable at the runtime role; see
[self-hosting.md](self-hosting.md).

## Pending password sign-in challenges

A password sign-in waiting for a two-factor code must be restarted if its
challenge was issued before this upgrade. The verification endpoint returns
`401 EXPIRED_CHALLENGE`, the existing response for an expired challenge.
Clients should return the user to password sign-in and obtain a fresh challenge.
Existing sessions remain valid according to their normal lifetime and
revocation rules. SSO challenges continue to use their existing format.

Complete the API rollout across all replicas before relying on the new
password-reset protection. A replica running older code can still accept an
older pending challenge. The change needs no new configuration or migration.

## Invitations and two-factor authentication

Invitations accepted by existing accounts with two-factor authentication
now show a confirmation and a sign-in link. The account must complete its
usual second factor before a session opens. API clients should handle the
`requiresSignIn: true` response from invitation acceptance.

A concurrent second-factor change or encryption-key rewrap may refuse an
in-progress sign-in. Retry with the current credentials and second factor.
Complete rollout of all API and web replicas before relying on this protection,
because older API replicas can still create sessions through the previous flow.

## Standard Upgrade Workflow

> [!WARNING]
> **Deployed from `main` before 2026-11-26, when LibreHR still ran Postgres
> 16?** That upgrade needs a manual dump and restore before anything else. Follow
> [Upgrading from Postgres 16 to Postgres 18](self-hosting.md#4-upgrading-from-postgres-16-to-postgres-18)
> first; the steps below assume the database already runs Postgres 18.

1. **Create a fresh pre-upgrade backup** (database and document storage; see
   [Backup and Restore](backup-restore.md)):

   ```bash
   ./infra/scripts/backup.sh /var/backups/librehr
   ```

2. **Read the release notes** of every version between yours and the new one
   (`CHANGELOG.md`), including the sections of this guide they point to. Some
   upgrades need the API stopped or a quiet window.

3. **Update the checkout** (compose file, Caddyfile, scripts) to the new
   release, and set the new version in `.env`. The version below is a
   placeholder; use an actual published tag and image version:

   ```bash
   git fetch --tags && git checkout v0.2.0
   # in .env:
   LIBREHR_VERSION=0.2.0
   ```

4. **Pull the new images and restart:**

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml pull
   docker compose --env-file .env -f infra/compose/docker-compose.yml up -d
   ```

   The API runs the pending database migrations when it starts, before it
   serves requests. They use a PostgreSQL advisory lock, so several API
   instances never run them twice. There is no separate migration step, and
   no `pnpm db:migrate` on the host (the production compose file publishes no
   Postgres port). If a migration fails, the API exits instead of serving and
   never becomes healthy; the error is in its log:

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml logs api
   ```

5. **Verify health:** `docker compose --env-file .env -f infra/compose/docker-compose.yml ps`
   shows every service `healthy`, and `curl -f https://hr.example.com/readyz`
   answers. That request goes through Caddy: the API publishes no port of its
   own, so `localhost:3001` is not reachable from the host. To ask the API
   directly, run the check inside its container:

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml exec api \
     wget -qO- http://localhost:3001/readyz
   ```

**Building from source** (the build override, see
[self-hosting](self-hosting.md#container-images)): update the checkout, then
run `up -d --build` with
`-f infra/compose/docker-compose.yml -f infra/compose/docker-compose.build.yml`
instead of steps 3 and 4.

## Published images and `LIBREHR_VERSION`

From this release the production compose file runs published images
(`<LIBREHR_IMAGE_PREFIX>-{api,worker,web}`) instead of building them, and
refuses to start until `LIBREHR_VERSION` and `LIBREHR_IMAGE_PREFIX` are set
in `.env`. If you upgrade a
stack that was built from source:

- To use the published images, add `LIBREHR_VERSION` (the release you check
  out) and `LIBREHR_IMAGE_PREFIX` (the image path in its release notes) to
  `.env`, then `pull` and `up -d` as above. Images you built earlier
  are no longer used; remove them with `docker image prune` once the stack is
  healthy.
- To keep building from source (Business edition, a custom
  `PUBLIC_API_URL`, or unreleased code), add
  `-f infra/compose/docker-compose.build.yml` to every compose command, and
  to `LIBREHR_COMPOSE` for the backup scripts. `LIBREHR_VERSION` and
  `LIBREHR_IMAGE_PREFIX` are still required (any prefix, for example
  `localhost/librehr`); the version only tags your local images. For a Business edition build,
  set `LIBREHR_EDITION=business` in `.env`.

## One employee record per user and organization (migration 0074)

Before this release, accepting a second invitation to the same organization
(after a role change or a re-invite) added another employee record for the
same person. Accepting now reuses the existing record, and migration 0074
(AUTH-005) adds the unique index `employees_org_user_uidx` so that a user
account is linked to at most one employee record per organization.

Where a user already has several records in one organization, the migration
keeps one linked to the account and unlinks the others. Nothing is deleted
and no other field changes: the unlinked records stay in the directory, with
their history, but no longer belong to a sign-in. The record that stays
linked is, in this order: a terminated one (so access that was withdrawn is
never given back by the upgrade), then the one most other data refers to
(time events, leave, employment periods, documents), then the oldest.

For each unlinked record the audit log gets one entry
`employee.user_unlinked_by_migration` (the unlinked employee as the resource,
the kept employee's id in the metadata), and the migration output prints the
totals. After upgrading, list them and decide per person whether to move
data by hand, terminate the extra record or leave it:

```sql
SELECT organization_id, resource_id AS unlinked_employee_id,
       metadata->>'keptEmployeeId' AS kept_employee_id
FROM audit_log
WHERE action = 'employee.user_unlinked_by_migration';
```

If the person signs in and sees an empty history, the data is on the
unlinked record. If someone who was rehired by a new invitation still cannot
sign in, their linked record is the terminated one: this was already the case
before the upgrade and needs an admin decision.

Writes to `employees` wait until the migration commits. Installs without
duplicates only get the index. Rollback: see the header of
`packages/db/migrations/0074_employees_org_user_unique.sql`.

## Employee CSV import no longer fills in missing values

Earlier releases stored made-up values for cells the CSV left empty: the
national ID `00000000T`, the job title `Employee`, the contract type
`indefinido` and the organization's first location (by name). The import now
stores only what the file holds. New optional columns `contract_type`
(`employmentType`) and `location_name` (`location`); a row with a job title
must give its contract type, and the reverse, and a location name must match
exactly one location. Such rows are reported per row and nothing is imported.

Records imported before this release keep the made-up values, and the
upgrade cannot remove them: the national ID is encrypted per row, so the
database cannot tell `00000000T` from a real ID, and an invented job title or
location is indistinguishable from a real one. Until corrected, the
placeholder ID appears in the gestoría export and in data-subject exports.
Review the employees created by CSV import (audit action
`employee.bulk_import` gives the dates) and correct their national ID,
employment period and location from each profile.

## Employee status is no longer writable through `PATCH /v1/employees/:id`

API clients and personal access tokens that sent `status` in
`PATCH /v1/employees/:id` now get `400 VALIDATION_FAILED`, as does any field
the endpoint does not know. End an employment with
`POST /v1/employees/:id/terminate`, which checks the last break-glass admin
of an SSO-required organization, revokes access and writes its own audit
entry. There is no API to set `on_leave` or to reinstate a terminated
employee in this release. The web app never used the removed field.

## Legacy teams (migration 0055)

Upgrade during a quiet window if you populated the legacy `teams` table
directly. Migration 0055 locks that table and copies its rows to
`org_groups` with `kind = 'team'`, preserving IDs, names, department and
lead links, and timestamps. It verifies those fields before retiring the
table. The old schema had no membership records to copy. Create dated team
memberships in the employee profile after upgrading.

Use matching API and web releases when upgrading or rolling back an
installation with teams. Older web releases reject team membership rows in
the directory.

Case-insensitive team-name collisions within an organization, group ID
collisions, names rejected by the group constraints, and cross-organization
department or lead links abort the transaction. The legacy table and its
rows stay intact on failure. Review the migration error, resolve the legacy
data with the organization owner, and rerun the upgrade. Keep the
pre-upgrade backup if an older release needs the legacy table.

## Retention enforcement switches (migration 0053)

Retention enforcement (ADM-005) can now delete old `audit_log` entries
(issue #193). Nothing changes on upgrade: it needs **both** switches, and both
are off by default.

- Instance: `RETENTION_ENFORCEMENT_ENABLED=true` in the worker environment.
- Organization: `retention_policies.enforcement_enabled` for the category.

While either is off, `retention.enforce` keeps writing its daily report and
deletes nothing. The default periods are pending confirmation by counsel
(`COMPLIANCE.md` section 5); do not turn enforcement on before your own legal
review. The purge goes through a `SECURITY DEFINER` function that only
`librehr_worker` may execute: on an install where the worker role was created
after the migrations, re-run `infra/scripts/create-worker-role.sh` so it gets
the new grant.

## Document files move to the storage volume (`STORAGE_LOCAL_DIR`)

Earlier releases ignored `STORAGE_LOCAL_DIR`: the API wrote uploaded document
files to `./data/storage` under its working directory, which in the container
is `/app/data/storage`, outside the `librehr_storage` volume. Files there are
lost whenever the container is recreated. The API now writes to
`STORAGE_LOCAL_DIR` (`/data/storage` in the bundled compose file, the volume),
and the image creates that directory owned by the API user.

A volume created by an earlier release is owned by `root`, so the API cannot
write to it. The API checks this at start and exits with "Storage directory is
not writable by the API user" (it logs only the path and the error code)
instead of failing later on the first upload. Before you recreate the `api`
container, save any files the old container holds; then fix the ownership
with a one-off container of the new image and start it:

```bash
# Before upgrading, with the old container still running
# (prints an error if there is nothing to save):
docker compose --env-file .env -f infra/compose/docker-compose.yml \
  cp api:/app/data/storage ./librehr-storage-copy
# Pull the new image, then fix the volume ownership (and restore the saved
# files, if the first command saved any) before starting the API:
docker compose --env-file .env -f infra/compose/docker-compose.yml pull api
docker compose --env-file .env -f infra/compose/docker-compose.yml \
  run --rm --no-deps --user root -v "$PWD/librehr-storage-copy:/restore:ro" \
  --entrypoint sh api -c \
  'cp -a /restore/. /data/storage/ 2>/dev/null; chown -R librehr:nodejs /data/storage'
docker compose --env-file .env -f infra/compose/docker-compose.yml up -d
```

The copy holds employee documents: delete it once the files are back in the
volume. A document whose file was already lost still has its database row;
downloading it answers "not found". Outside Docker, set `STORAGE_LOCAL_DIR`
to the directory that already holds your files (by default `./data/storage`
relative to where the API starts), or move them there.

## Runtime grants re-asserted; development password check (migration 0052)

Migration 0015 created `librehr_app` with the development password
`librehr_dev_password` whenever the role did not exist yet, and it ignored any
error in its grant block. Installs whose roles came from
`infra/postgres/init/00-roles.sh` (the bundled compose files) are not
affected by the password: the script creates the roles first, with the
passwords from `.env`. A database provisioned by hand, where migrations ran
with a role allowed to create roles and `librehr_app` did not exist yet, may
still have a `librehr_app` that accepts that password from anywhere
`pg_hba.conf` allows.

Migration 0052 re-applies the grants of `librehr_app` that 0015 may have
skipped (schema usage, table and sequence privileges, default privileges for
new tables), and puts the restricted tables back to their intended
privileges: no `UPDATE` or `DELETE` on `time_events`, `leave_ledger`,
`audit_log` and `timesheet_closures`, and no access at all to
`sso_login_requests`. On an install where 0015 worked, nothing changes. If
`librehr_app` does not exist, it prints a warning and changes nothing. It
takes no lock on tenant rows.

A migration cannot read or change passwords, so check the roles yourself:

1. Run `pnpm run doctor` with the production `DATABASE_URL` and
   `NODE_ENV=production`. It tries to sign in as `librehr_app`,
   `librehr_owner` and `librehr_worker` with the development password on the
   configured server and fails if any of those logins works (or the server
   trusts every login). An install that copied `.env.example` created
   `librehr_worker` with `LIBREHR_WORKER_PASSWORD=librehr_dev_password`.
2. If it fails, choose a new password (`openssl rand -hex 32`) and set it as
   the bootstrap superuser with psql's `\password` command, which asks for it
   twice and sends it hashed, so it never reaches the server log or your shell
   history:

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml exec postgres \
     sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
   # at the psql prompt:
   \password librehr_app
   ```

   Outside compose, connect `psql` as the bootstrap superuser instead. Do the
   same for every other role doctor names (`\password librehr_owner`,
   `\password librehr_worker`; avoid `ALTER ROLE librehr_worker PASSWORD '...'`,
   which sends the password in clear text to the server log). Then put the new
   password in `LIBREHR_APP_PASSWORD` (or `LIBREHR_OWNER_PASSWORD`,
   `LIBREHR_WORKER_PASSWORD`) and in the database URLs that use it
   (`WORKER_DATABASE_URL` for `librehr_worker`), restart `api` and `worker`,
   and run doctor again.

From this release a unit test rejects any new migration that sets a role
password from a literal or swallows every error with `WHEN OTHERS THEN NULL`
(see [Security rules for migrations](../security/migrations.md)).

## Encrypted fields are bound to their row

National ids, IBANs, two-factor secrets and SSO client secrets are now written
as version 2 envelopes, bound to the table, column, organization and row they
belong to. A value copied to another employee, user, column or organization
(for example by a manual `UPDATE`) no longer decrypts: the API answers that
request with a generic 500 and logs a warning naming the table, column and row
id, never the value. Values written by earlier releases (version 1) keep
decrypting, and a version 1 SSO client secret is rewritten as version 2 the
next time the configuration is saved. Uploaded document files are not bound to
their row yet.

Before upgrading, take a database backup: an earlier release cannot read the
version 2 values this release writes, so rolling back means restoring that
backup (values entered since the upgrade are then lost).

## Re-encrypting stored secrets (`crypto-rewrap`)

A new operator command rewrites every stored national id, IBAN, SSO client
secret and two-factor secret as a version 2 envelope under the active key
(webhook signing secrets are sealed with `WEBHOOK_SECRET_KEY` instead):
values written by earlier releases (version 1), values under a rotated-out key
and legacy plaintext SSO client secrets and two-factor secrets. Run it once
after upgrading, and after every key rotation, from the API container:

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml exec api node --import tsx apps/api/src/cli/crypto-rewrap.ts --dry-run
docker compose --env-file .env -f infra/compose/docker-compose.yml exec api node --import tsx apps/api/src/cli/crypto-rewrap.ts
```

It connects with `DATABASE_MIGRATION_URL`, is safe to run while the API
serves traffic and to run again, and logs counts and row ids only. See
[Rotating the encryption key](self-hosting.md#rotating-the-encryption-key) for
what it does and what a failure means. A later release removes the API's
fallback that still reads plaintext SSO client secrets, so run it before
that release.

## Encryption keys must be 32 bytes in production (`ENVELOPE_MASTER_KEY`)

The API now refuses to start, in every environment, unless
`ENVELOPE_MASTER_KEY` and every key in `ENVELOPE_PREVIOUS_KEYS` is base64 of
exactly 32 bytes, the shape `openssl rand -base64 32` gives and the documented
setup always asked for. Builds from `main` before this release accepted any
value of 32 or more characters and silently stretched it with SHA-256. That
fallback is gone, and so is the `ENVELOPE_LEGACY_DERIVED_KEY` switch that kept
it working in production: this release ignores the variable, and it refuses a
passphrase in `ENVELOPE_PREVIOUS_KEYS` too. The error names the variable, never
its value.

If the API refuses your key, the values stored so far are encrypted under the
stretched key and this release cannot read them. Do not set a fresh key to get
the API up: national ids, IBANs, SSO client secrets and two-factor secrets
would stay unreadable. Move to a strict key first, **on the
version you run now** (if you already upgraded, go back to the images you ran
before, with the same `.env`):

1. If that version needed `ENVELOPE_LEGACY_DERIVED_KEY=true` to start, keep it
   set for these steps.
2. Rotate to a new key: put the old value in `ENVELOPE_PREVIOUS_KEYS` (for
   example `v1:<old key>`; that version still accepts a passphrase there), set
   a new `ENVELOPE_MASTER_KEY` from `openssl rand -base64 32` and
   `ENVELOPE_KEY_ID=v2`, and restart. See
   [Rotating the encryption key](self-hosting.md#rotating-the-encryption-key).
3. Run the `crypto-rewrap` command on that version until it reports no
   failures (see
   [Re-encrypting stored secrets](#re-encrypting-stored-secrets-crypto-rewrap)).
4. Only then upgrade, with the old passphrase removed from
   `ENVELOPE_PREVIOUS_KEYS` and `ENVELOPE_LEGACY_DERIVED_KEY` removed from
   `.env`.

`crypto-rewrap` rewrites database fields only. Uploaded document files stay
sealed under the key that was active when they were uploaded, and this release
cannot open files sealed under a passphrase key. If documents were uploaded
while your passphrase key was active, do not upgrade yet: stay on your current
version and open an issue, so the files are not left unreadable.

`ENVELOPE_KEY_ID` is now used: new values record it. Values written before
this release all say `v1`; the API still decrypts them with whichever
configured key matches.

## Worker database role `librehr_worker` (migration 0051)

This release adds `librehr_worker`, a database role for the worker's job
handlers, and the worker now runs them as that role. Until now it ran them as
`librehr_owner`, which owns every table and could lift the append-only and
Row-Level Security protections.
`librehr_worker` is `NOSUPERUSER`, `NOBYPASSRLS` and `NOINHERIT`, inherits
only `librehr_app` (without `SET ROLE` to it), and gets a few worker-only
grants from migration 0051: `UPDATE` on `time_exports`, `INSERT` and `DELETE`
on `time_export_files`, and `EXECUTE` on the scheduler and export dispatch
functions. It gets no `UPDATE` or `DELETE` on `time_events`, `leave_ledger` or
`audit_log`. The API role `librehr_app` keeps its read-only access to exports.

The production compose file now requires `LIBREHR_WORKER_PASSWORD`, and a
production worker refuses to start without `WORKER_DATABASE_URL` (see below).
Fresh
installs create the role from `infra/postgres/init/00-roles.sh`. Existing
installs create it once as the bootstrap superuser, because migrations run as
`librehr_owner`, which cannot create roles:

1. Add `LIBREHR_WORKER_PASSWORD` to `.env` (`openssl rand -hex 32`).
2. Recreate the Postgres container so it sees the variable, then run the
   script inside it:

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml up -d postgres
   docker compose --env-file .env -f infra/compose/docker-compose.yml exec -T postgres \
     sh -s < infra/scripts/create-worker-role.sh
   ```

   Outside compose, run `infra/scripts/create-worker-role.sh` with
   `LIBREHR_WORKER_PASSWORD` set and the libpq variables (`PGHOST`, `PGUSER`,
   `PGDATABASE`, ...) pointing at the bootstrap superuser.

The script is idempotent and works before or after migration 0051: whichever
runs second applies the worker grants (through
`librehr_grant_worker_privileges()`). This also restores the notice outbox worker grants from migration 0077. Re-running it resets the role's
attributes and password. `pnpm run doctor` reports a missing role as a warning
and fails if the role is a superuser, has `BYPASSRLS`, owns objects or is a
member of `librehr_owner`.

### Worker connection settings

The worker now uses two connections:

| Variable                                     | Role             | Used by                                        |
| -------------------------------------------- | ---------------- | ---------------------------------------------- |
| `DATABASE_MIGRATION_URL` (or `DATABASE_URL`) | `librehr_owner`  | pg-boss only: it creates and owns `pgboss`     |
| `WORKER_DATABASE_URL`                        | `librehr_worker` | Every job handler, bound by Row-Level Security |

The bundled compose file builds `WORKER_DATABASE_URL` from
`LIBREHR_WORKER_PASSWORD`. Manual installs add it to the worker's environment
after creating the role:

```bash
WORKER_DATABASE_URL=postgres://librehr_worker:<LIBREHR_WORKER_PASSWORD>@<host>:5432/librehr
```

With `NODE_ENV=production` the worker refuses to start when
`WORKER_DATABASE_URL` is missing, still contains a development password, or
connects as `librehr_owner`, the migration or pg-boss user, `postgres` or
`POSTGRES_USER`. The error names the variable, never the user or password.
Jobs (accruals, close-day, retention, exports) do not run until this is fixed,
so create the role and set the variable before you start the new worker.
Outside production a missing `WORKER_DATABASE_URL` falls back to the pg-boss
URL, as before. Local development: `.env.example` now sets
`WORKER_DATABASE_URL`; a dev database created before this release has no
`librehr_worker` role, so run `infra/scripts/create-worker-role.sh` against it
(with `LIBREHR_WORKER_PASSWORD=librehr_dev_password`) or recreate the dev
volume.

Rollback: point `WORKER_DATABASE_URL` at the previous owner URL only on a
non-production worker; a production worker refuses it, so roll back the
release instead. For the grants, see the header of
`packages/db/migrations/0051_worker_role_grants.sql`.

## Kiosk badges become unique per organization (migration 0050)

Migration 0050 (TIM-010) makes the database enforce what the API now checks:
a kiosk badge belongs to at most one employee of an organization, and it is
3 to 64 characters of letters, digits, `.`, `_`, `:` and `-`, never shaped
like an email or an employee id. Before adding the unique index
`employees_org_badge_uidx` and the check `employees_badge_format_chk`, it
clears, in each organization:

- every badge that more than one employee of the organization holds (all of
  them, terminated employees included, because the database cannot tell
  which assignment is the right one), and
- every badge outside the allowed format.

Those employees can no longer sign in at the kiosk with their badge until an
admin assigns one again from their profile (**Set badge**); signing in with
the PIN and their email or id still works. For each organization where badges
were cleared, the audit log gets one entry
`employee.kiosk_badge_cleared_by_migration` with the counts (no badge
values), and the migration output prints the totals. The cleared values are
not kept in the database: if you need them, read them from the pre-upgrade
backup.

Writes to `employees` wait until the migration commits; it runs one update
per organization and is quick on SMB-sized data. Rollback: see the header of
`packages/db/migrations/0050_employees_badge_unique.sql`.

## SSO sign-in requests behind functions and RLS (migration 0049)

Migration 0049 (AUTH-004) closes direct access to `sso_login_requests`, the
table that holds the PKCE verifier and nonce of every SSO sign-in in
progress. The runtime role `librehr_app` loses every privilege on it; a
sign-in now starts through the new `SECURITY DEFINER` function
`librehr_auth_sso_begin` (which also purges requests older than one day),
and the existing `librehr_auth_sso_consume` and
`librehr_auth_sso_resolve_user` are replaced in place with the same
signatures. Row level security is enabled and forced, with the usual tenant
policy plus a policy for `librehr_owner` that only applies while those
functions run (the `librehr.sso_login` setting, as migration 0045 does for
time exports).

No rows change and no lock on tenant data is held beyond the `ALTER TABLE`
on this small table, so sign-ins in progress keep working. Deploy the API of
the same release together with the migration: an older API still inserts
into the table directly and its SSO sign-ins fail with "permission denied"
until it is updated. Run the migration as `librehr_owner` (see "Upgrading
existing installs to the restricted database roles" below); if you later
re-run the broad `GRANT ... ON ALL TABLES` of that section, also run
`REVOKE ALL ON sso_login_requests FROM librehr_app;`. Rollback: see the
header of `packages/db/migrations/0049_sso_login_requests_rls.sql`.

## One holiday calendar per location and year (migration 0048)

Earlier releases could create two holiday calendars for the same location
and year when two requests arrived at the same time, and a holiday added to
one copy was missing from the other. Migration 0048 merges each set of
duplicates into its oldest calendar (LEA-003): the holidays of the newer
copies move to it, a day that appears more than once (same date, name and
scope) is kept once, and the empty copies are deleted. It then adds the
unique index `holiday_calendars_org_loc_year_uidx` on
`(organization_id, location_id, year)` and drops the plain index it
replaces.

The migration only rewrites rows of locations that had duplicates, holds a
short lock on `holiday_calendars` while the index is built, and is safe on a
populated database. Rollback: recreate the plain index
`holiday_calendars_org_loc_year_idx` on the same columns and drop
`holiday_calendars_org_loc_year_uidx`, together with the previous API
release; merged calendars are not split again.

## Enabling 2FA revokes personal access tokens (migration 0039)

From this release, enabling two-factor authentication ends the account's
other sessions (as before) **and revokes all of its personal access tokens,
in every organization it belongs to**. Integrations that use those tokens
stop working until the user creates new ones; the setup dialog says so before
the user confirms. Each revoked token is in the audit log of its own
organization as `token.revoke` with `reason: "2fa_enabled"`.

Migration 0039 only adds the function `librehr_revoke_user_tokens(uuid)`
(`SECURITY DEFINER`, pinned `search_path`, `EXECUTE` for `librehr_app` only).
It changes no table, policy or existing grant, takes no lock on tenant data,
and is safe on a populated database. Like the functions of migration 0019,
run it as `librehr_owner` (see "Upgrading existing installs to the restricted
database roles" below). Rollback: `DROP FUNCTION
librehr_revoke_user_tokens(uuid);` together with the previous API release.

## Leave balances per leave type (migration 0033)

Migration 0033 adds `leave_ledger.leave_type_id` and backfills it for usage,
reversal and accrual entries whose origin is recorded (LEA-005). It holds an
exclusive lock on `leave_ledger`, `leave_requests`, `leave_policies` and
`leave_types` for one pass over the ledger, so leave screens wait until it
commits; on very large ledgers, upgrade in a quiet window. No downtime is
otherwise needed.

After the upgrade:

- Entries the backfill cannot attribute (manual adjustments, hand-seeded
  rows) show as an **Unassigned** balance. Re-book them with two adjustments:
  `leaveTypeId: null` with the negative amount and the right leave type with
  the positive one. See `docs/guides/leave-accrual.md`.
- Only leave types an employee has a policy for limit their requests. Assign
  policies if you relied on the old single pooled balance check.
- **API change:** `POST /v1/leave/adjust` requires `leaveTypeId` (a leave
  type id, or `null` for the unassigned bucket). Clients that omit it get
  `400 VALIDATION_ERROR`. `GET /v1/leave/balance` adds `byType`; its
  top-level totals remain the sum over all types.

## Hashed session and invitation tokens (migration 0026)

Session tokens and invitation-link tokens are now stored as SHA-256 digests
instead of in plain text, so a database dump or backup no longer contains
usable sessions or invitation links. Migration `0026_hash_bearer_tokens.sql`
rewrites the existing rows: signed-in users stay signed in and pending
invitation links keep working.

- **Stop the API (and worker) before step 4 for this release**; the new API
  then migrates when it starts. If the old API keeps serving after the migration,
  until the restart: it rejects every existing session (users see sign-in
  errors); sessions it creates are lost at the restart; a sign-out it handles
  does not delete the (hashed) session row; and invitations created in that
  window have links that never work, so re-send them.
- Never re-run `0026_hash_bearer_tokens.sql` by hand: it would hash the
  digests again and sign everyone out.
- The migration briefly lifts `FORCE ROW LEVEL SECURITY` on `invitations`
  inside its own transaction, which requires the migration role to own the
  table. Installs that completed
  [the restricted-roles upgrade](#upgrading-existing-installs-to-the-restricted-database-roles)
  already satisfy this.
- Backups taken before this upgrade still contain raw tokens. They expire
  (sessions after 7 days, invitations after 7 days), but protect and expire
  those backups under your retention policy.

## Time-tracking export indexes (migration 0027)

Migration `0027_time_events_export_indexes.sql` adds two indexes on
`time_events` that speed up time-tracking exports (TIM-006). The migration
runner applies each file in a transaction, so the indexes are built without
`CONCURRENTLY`: while they build, clock-ins and corrections wait (reads are
not affected). On small installs this takes moments; on large ones, run step 4
in a quiet window, outside working hours.

## Time-limited auditor access (migration 0029)

Migration `0029_auditor_access_expiry.sql` makes the inspector/auditor role
time-limited (TIM-008). It adds an access end date to memberships and
invitations and a per-organization maximum access period
(`auditor_access_max_days`, default 90 days).

- **Existing auditors get 90 days from the upgrade.** Before this release an
  auditor's access had no end. The migration sets every existing auditor's
  end date to 90 days after the moment it runs, so nobody loses access at
  upgrade time. After that date the auditor can no longer sign in, and their
  sessions and API tokens stop working.
- **To keep an auditor longer**, an admin extends the end date in
  **Settings -> Inspector access** (`/settings/auditors`), up to the
  organization's maximum, which is also set there. To end access now, use
  **Revoke access** on the same page.
- Pending auditor invitations created before the upgrade get the same 90
  days.
- Inviting an auditor now requires the last day of access (`accessUntil`,
  `YYYY-MM-DD` in the organization's time zone, in `POST /v1/invitations`);
  API clients that invite auditors must send it. Sending it for any other
  role is rejected with `400`.
- The database now refuses an auditor membership or invitation without an
  end date (`CHECK` constraints). Scripts that insert auditors directly must
  set `access_expires_at`.
- **Locks.** The migration lifts `FORCE ROW LEVEL SECURITY` on `memberships`
  and `invitations` inside its own transaction to run the backfill (like
  migration 0026) and adds the constraints. These statements take an
  `ACCESS EXCLUSIVE` lock on both tables until the migration commits. Every
  sign-in, session and token lookup reads `memberships`, so authenticated
  requests wait for that moment. It is short on typical installs; on large
  ones run the upgrade in a quiet window.
- **Rollback.** Migrations are forward-only. If 0029 must be undone, stop
  the API and restore the database from the backup taken in step 1 of the
  standard workflow. Recreating `librehr_auth_membership` from
  `0021_terminated_access.sql` alone is not a rollback: it removes the
  expiry check, so expired auditors would regain access.

## Leave carry-over, expiry and true-up (migration 0036)

Migration 0036 is additive and safe on a populated database:

- `leave_policies.carryover_enforced` (boolean, default `false`): every
  existing policy is **not enforced**, so no installation starts losing
  days on upgrade;
- `leave_ledger.expires_on` (nullable date) for the expiry date of
  carried-over days, fixed at the year-end close;
- a partial unique index on `leave_ledger` (`leave_ledger_year_end_once`,
  for `carryover`, `forfeit` and `expiry` entries) and column comments.

Both columns are catalog-only changes (no table rewrite). Building the index
briefly blocks ledger writes (leave approvals, cancellations, adjustments);
on a very large ledger upgrade in a quiet window. No RLS policy or grant
changes, and no earlier release wrote those entries with a `source_ref`.

If you opted in to `leave.accrue`, from this release it also:

- writes **negative `accrual` entries** when more was accrued than is due
  (for example a termination recorded after the month was accrued). On the
  first run after the upgrade, every such earlier over-accrual of the
  current year is corrected at once. If you corrected some by hand with an
  `adjustment`, the days are taken back twice: review the ledger first;
- credits `upfront` policies for the month that starts, so the next year's
  allowance arrives on 1 January instead of after January;
- in the January run, settles the previous year (final true-up) and
  **carries the whole remaining balance over** per leave type. Nothing is
  forfeited or expired unless an administrator turns on "Cap carry-over,
  forfeit the excess and expire carried days" for a policy (Settings >
  Leave policies). Only then do `carryover_max_days` and
  `carryover_expiry_months` (defaults: 5 days, 3 months) apply, and even
  then employees with leave protected by ET art. 38.3 (incapacity,
  pregnancy, birth, adoption, breastfeeding) in that year or the year before
  keep their whole balance.
  Check your collective agreement and those two settings before turning it
  on. Entries without a leave type (the "unassigned" bucket) are never
  touched.

See [leave accrual](leave-accrual.md#year-end-carry-over-forfeit-and-expiry-issue-116)
and `COMPLIANCE.md` §6. The web app shows the new `forfeit` entries in the
balance history as "Forfeited at year end". The API changes are additive:
`GET /v1/leave/balance` gains `totalExpired` (forfeited plus expired days,
positive) at the top level and per leave type, so accrued − used +
carry-over + adjustments − expired is the balance; leave policies gain
`carryoverEnforced`, which `POST` accepts (default `false`) and `PATCH`
can set.

## Job scheduler (migration 0035)

From this release the worker schedules its periodic jobs itself
([job scheduler](job-scheduler.md)), and the scheduler is **on by default**.
Once the new worker starts:

- `time.close-day` reminds employees of missing clock-outs for the last 2
  closed days;
- `audit.verify-chain` verifies the time-record chains daily;
- `retention.enforce` runs daily as a dry-run report (counts and one audit
  entry per organization; it deletes nothing), and `retention.sweep-global`
  deletes password reset links older than 30 days once a day;
- `leave.accrue` does **not** run unless you opt in by listing it in
  `SCHEDULER_JOBS`
  (`time.close-day,audit.verify-chain,retention.enforce,leave.accrue`). Its
  first run writes the whole year-to-date accrual (January to the end of the
  month) in one entry per employee and policy, minus earlier `accrual`
  entries. Earlier `adjustment` entries are **not** subtracted, so if you kept
  balances right with manual adjustments while nothing accrued, review the
  ledger and correct it before opting in, or days are credited twice.

To keep the old behaviour (nothing scheduled), set `SCHEDULER_ENABLED=false`.
Migration 0035 only adds the function the scheduler uses to list
organizations. It changes no table and is safe on a populated database.

## pg-boss queue policy

The worker creates its queues with the `exclusive` policy so that a job sent
with a `singletonKey` (for example one accrual run per organization and date)
is not queued twice. pg-boss never changes the policy of a queue that already
exists, so a database whose queues were created by an earlier version keeps
the `standard` policy, where `singletonKey` does not deduplicate. At startup
the worker logs a warning for each such queue (`msg: "pg-boss queue has an
unexpected policy..."` with `queue`, `actualPolicy` and `expectedPolicy`).

To fix a queue named in that warning:

1. Stop whatever enqueues to the queue (for the scheduled queues, nothing
   else is needed) and wait until it is empty:

   ```sql
   SELECT state, count(*) FROM pgboss.job WHERE name = '<queue>' GROUP BY state;
   ```

   Only `completed`, `cancelled` or `failed` rows should remain. Note any
   `failed` jobs you still want to re-drive.

2. Stop the worker, then delete the queue (this also deletes its job rows):

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml stop worker
   docker compose --env-file .env -f infra/compose/docker-compose.yml run --rm -w /app/apps/worker worker \
     node --input-type=module -e "import { PgBoss } from 'pg-boss'; const b = new PgBoss({ connectionString: process.env.DATABASE_MIGRATION_URL, schema: 'pgboss' }); await b.start(); await b.deleteQueue(process.argv[1]); await b.stop();" '<queue>'
   ```

3. Start the worker. It recreates the queue with the `exclusive` policy and
   the warning no longer appears.

## Upgrading existing installs to the restricted database roles

From this release the API serves every request as the `librehr_app` role
(`NOSUPERUSER`, `NOBYPASSRLS`), so PostgreSQL Row-Level Security isolates
organizations even if application code has a bug. Migrations and the worker
run as `librehr_owner`, which also loses `BYPASSRLS`. Identity lookups that
happen before an organization is known (sign-in, sessions, personal access
tokens, invitation links, SSO discovery) go through narrow `SECURITY DEFINER`
functions added by migration `0019`.

Installs created from the current `infra/postgres/init/00-roles.sh` only need
step 4. Older installs, where `DATABASE_URL` pointed at the bootstrap superuser
(`POSTGRES_USER`) or migrations ran as that user, need all steps. Do them
**before** starting the new version, so migrations `0018` and `0019` run as
`librehr_owner`.

1. **Back up** the database (see the standard workflow above) and stop `api`
   and `worker`.

2. **Choose passwords** for both roles (`openssl rand -hex 32` each) and put
   them in `.env` as `LIBREHR_OWNER_PASSWORD` and `LIBREHR_APP_PASSWORD`. The
   init script never runs again on an existing volume, so the next step applies
   them. Use hex, not base64: these passwords end up inside
   `postgres://user:password@host` URLs, where base64's `/` and `+` break
   parsing. A password you choose yourself must be URL-encoded in the URL
   (`/` as `%2F`, `+` as `%2B`, `@` as `%40`, ...); the API and worker refuse
   to start with an unparseable database URL.

3. **Fix roles, ownership and grants** as the bootstrap superuser. Save the
   script below as `upgrade-roles.sql` and run it with the passwords passed as
   psql variables (they are quoted as literals and never echoed):

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml cp upgrade-roles.sql postgres:/tmp/upgrade-roles.sql
   docker compose --env-file .env -f infra/compose/docker-compose.yml exec postgres sh -c      'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v owner_password="$LIBREHR_OWNER_PASSWORD" -v app_password="$LIBREHR_APP_PASSWORD" -f /tmp/upgrade-roles.sql'
   ```

   The script creates the roles if they are missing, removes `BYPASSRLS` from
   both, and hands every object in the `public` and `pgboss` schemas created by
   the bootstrap superuser to `librehr_owner`. It does this object by object
   because `REASSIGN OWNED BY <bootstrap user> TO librehr_owner` is refused for
   the bootstrap superuser of the official image ("required by the database
   system"). Extension objects stay with the superuser. Everything runs in one
   transaction.

   ```sql
   \set ON_ERROR_STOP on
   BEGIN;

   -- 1. Roles: create them if missing, then enforce their attributes.
   SELECT 'CREATE ROLE librehr_owner'
   WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_owner') \gexec
   SELECT 'CREATE ROLE librehr_app'
   WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_app') \gexec
   ALTER ROLE librehr_owner WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
     NOREPLICATION NOBYPASSRLS PASSWORD :'owner_password';
   ALTER ROLE librehr_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
     NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD :'app_password';

   -- 2. Hand objects created by the bootstrap superuser to librehr_owner.
   --    (REASSIGN OWNED BY is refused for the bootstrap superuser of the
   --    official image, because it also owns the system catalogs.)
   DO $$
   DECLARE
     stmt text;
   BEGIN
     FOR stmt IN
       SELECT format('ALTER %s %s OWNER TO librehr_owner',
                     CASE c.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW'
                                    WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END,
                     c.oid::regclass)
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'pgboss')
         AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
         AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
         -- sequences owned by a column follow their table
         AND NOT EXISTS (SELECT 1 FROM pg_depend d
                         WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                           AND d.deptype IN ('a', 'i'))
         AND NOT EXISTS (SELECT 1 FROM pg_depend d
                         WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                           AND d.deptype = 'e')
       UNION ALL
       SELECT format('ALTER %s %s OWNER TO librehr_owner',
                     CASE p.prokind WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
                     p.oid::regprocedure)
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname IN ('public', 'pgboss')
         AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
         -- functions of extensions (pgcrypto, uuid-ossp, btree_gist) stay put
         AND NOT EXISTS (SELECT 1 FROM pg_depend d
                         WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                           AND d.deptype = 'e')
       UNION ALL
       SELECT format('ALTER TYPE %s OWNER TO librehr_owner', t.oid::regtype)
       FROM pg_type t
       JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE n.nspname IN ('public', 'pgboss')
         AND t.typtype IN ('e', 'd')
         AND t.typowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
         AND NOT EXISTS (SELECT 1 FROM pg_depend d
                         WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid
                           AND d.deptype = 'e')
       UNION ALL
       SELECT format('ALTER SCHEMA %I OWNER TO librehr_owner', n.nspname)
       FROM pg_namespace n
       WHERE n.nspname IN ('public', 'pgboss')
     LOOP
       EXECUTE stmt;
     END LOOP;
   END $$;
   SELECT format('ALTER DATABASE %I OWNER TO librehr_owner', current_database()) \gexec

   -- 2b. The identity-lookup policies of migration 0019 were created for the
   --     role that ran it. The lookup functions now run as librehr_owner, so
   --     the policies must apply to it too (migration 0020 repeats this).
   --     Skipped automatically when 0019 has not run yet.
   DO $$
   DECLARE
     pol record;
   BEGIN
     FOR pol IN
       SELECT policyname, tablename
       FROM pg_policies
       WHERE schemaname = 'public'
         AND policyname IN ('memberships_identity_lookup',
                            'personal_access_tokens_identity_lookup',
                            'invitations_identity_lookup',
                            'sso_configurations_identity_lookup')
     LOOP
       EXECUTE format('ALTER POLICY %I ON public.%I TO librehr_owner',
                      pol.policyname, pol.tablename);
     END LOOP;
   END $$;

   -- 3. Runtime role privileges, including on tables the owner creates later.
   SELECT format('GRANT CONNECT ON DATABASE %I TO librehr_app', current_database()) \gexec
   GRANT USAGE ON SCHEMA public TO librehr_app;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO librehr_app;
   GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO librehr_app;
   ALTER DEFAULT PRIVILEGES FOR ROLE librehr_owner IN SCHEMA public
     GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO librehr_app;
   ALTER DEFAULT PRIVILEGES FOR ROLE librehr_owner IN SCHEMA public
     GRANT USAGE, SELECT ON SEQUENCES TO librehr_app;
   -- Append-only tables never accept UPDATE/DELETE (migration 0018 repeats this).
   REVOKE UPDATE, DELETE, TRUNCATE ON time_events, leave_ledger, audit_log FROM librehr_app;
   -- Migration 0078: the audit chain links are maintained only by triggers.
   REVOKE ALL ON audit_chain_links FROM librehr_app;
   -- Migration 0077: the API inserts notice emails; only the worker reads or removes them.
   REVOKE SELECT, UPDATE, DELETE, TRUNCATE ON notice_email_outbox FROM librehr_app;
   GRANT INSERT ON notice_email_outbox TO librehr_app;
   -- Migration 0079: the API queues webhook deliveries; only the worker reads or updates them.
   REVOKE SELECT, UPDATE, DELETE, TRUNCATE ON webhook_delivery_outbox FROM librehr_app;
   GRANT INSERT ON webhook_delivery_outbox TO librehr_app;

   COMMIT;
   ```

4. **Point the API at the runtime role.** The bundled compose file now sets
   `DATABASE_URL` to `librehr_app` and `DATABASE_MIGRATION_URL` to
   `librehr_owner`. If you maintain your own compose file or environment, set:

   ```text
   DATABASE_URL=postgres://librehr_app:<LIBREHR_APP_PASSWORD>@postgres:5432/librehr
   DATABASE_MIGRATION_URL=postgres://librehr_owner:<LIBREHR_OWNER_PASSWORD>@postgres:5432/librehr
   ```

   `DATABASE_APP_URL` is no longer used; remove it. The worker keeps
   `DATABASE_MIGRATION_URL` (it owns the `pgboss` schema) and no longer needs
   `DATABASE_URL`.

5. **Start the stack** and check the roles:

   ```sql
   SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname LIKE 'librehr_%';
   ```

   Both roles must show `f` / `f`. Existing sessions keep working: sessions
   created before this release open in the user's oldest membership.
