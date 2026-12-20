# Backup and Restore

LibreHR keeps its data in two places: the Postgres database and the document
storage volume (`librehr_storage`, mounted at `/data/storage` in the API
container). A backup needs both, and it is useless without the keys in your
`.env`. Back up regularly, and practise a restore at least once a quarter.

With `STORAGE_DRIVER=s3` the documents live in your S3-compatible bucket
instead of the volume, and these scripts do not copy it: back the bucket up
(or turn on object versioning) with your object store's tools, at the same
time as the database dump.

`infra/scripts/backup.sh` and `infra/scripts/restore.sh` work with the
production compose stack. They run from the repository root, where `.env`
lives, and drive `docker compose --env-file .env -f infra/compose/docker-compose.yml`.
Postgres needs no published port: the scripts run `pg_dump`, `pg_restore`
and `psql` inside the `postgres` container. To use another env file or
compose file, set `LIBREHR_COMPOSE` to the full compose command; if you build
the images from source, include the build override:
`LIBREHR_COMPOSE="docker compose --env-file .env -f infra/compose/docker-compose.yml -f infra/compose/docker-compose.build.yml"`.
Restore with the release that took the backup: set `LIBREHR_VERSION` in
`.env` to the `appVersion` in the backup's `manifest.json` before you start
the stack, and upgrade afterwards.

## 1. What a backup contains

Each run writes one archive, `librehr_backup_<UTC timestamp>.tar` (or
`.tar.age` when encrypted), readable only by the user who ran it
(`umask 077`). It holds:

| File            | Content                                                                                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `database.dump` | `pg_dump --format=custom` of the LibreHR database, **with owners and grants**.                                                                                                                                           |
| `storage.tar`   | The document storage volume, taken after the dump.                                                                                                                                                                       |
| `manifest.json` | Time, LibreHR version, last migration, Postgres version, and fingerprints of `ENVELOPE_MASTER_KEY`, `TIME_CHAIN_KEY` and `WEBHOOK_SECRET_KEY` (a SHA-256 that does not reveal a key; `<NAME>_FILE` wins, as in the API). |
| `SHA256SUMS`    | Checksums of the three files above.                                                                                                                                                                                      |

The dump runs as the bootstrap superuser (`POSTGRES_USER`). The owner role
cannot take it: row-level security is forced on every tenant table and binds
`librehr_owner` too.

Ownership and grants matter. The runtime role `librehr_app` reads tenant
tables only through the grants the migrations set up, the append-only tables
(`time_events`, `leave_ledger`, `audit_log`, ...) rely on revoked `UPDATE`
and `DELETE`, and the `SECURITY DEFINER` lookups rely on their owner and on
`EXECUTE` being revoked from `PUBLIC`. A dump without owners or privileges
(what `backup.sh` took before this release) restores into a database where
the API cannot read anything. Take a new backup with the current script.

## 2. The keys are not in the backup

`ENVELOPE_MASTER_KEY` decrypts the sensitive fields, `TIME_CHAIN_KEY`
verifies the time-record chain (TIM-002), and `WEBHOOK_SECRET_KEY` opens the
webhook signing secrets. Without them a backup is unreadable or
unverifiable; stored **with** it, they hand the special-category data to
whoever gets the backup. So:

- Keep a copy of `.env` (at least these three keys and the database role
  passwords) in a password manager or secrets vault, **separate** from the
  backups and off the LibreHR host.
- Never store `.env` next to the backup archives.
- `restore.sh` refuses to restore when the keys configured for the `api`
  service do not match the fingerprints in the manifest.

## 3. Encryption

`COMPLIANCE.md` (section 4) requires encrypted backups. `backup.sh` encrypts
the archive with [age](https://age-encryption.org) when you give it a
recipient (a public key), so the host writes backups it cannot read:

```bash
age-keygen -o librehr-backup.key   # on a trusted machine, not the LibreHR host
# note the "public key: age1..." line; keep librehr-backup.key offline
export BACKUP_AGE_RECIPIENT="age1..."
./infra/scripts/backup.sh /var/backups/librehr
```

`BACKUP_AGE_RECIPIENT` takes one or more space-separated public keys;
`BACKUP_AGE_RECIPIENTS_FILE` takes a file of them. The `age` binary must be
installed on the host. Without a recipient the script still writes the
backup, and prints a warning: you are then responsible for keeping it only
on encrypted storage.

## 4. Taking backups

```bash
./infra/scripts/backup.sh /var/backups/librehr
```

The stack must be running; the database is dumped live, in one consistent
snapshot. The script stops at the first error and leaves no partial archive.

**Retention.** After a successful backup, the script deletes its own
archives (`librehr_backup_*.tar*`) older than `BACKUP_RETENTION_DAYS` days
(default **35**, `COMPLIANCE.md` section 5) from the destination directory,
and nothing else. `BACKUP_RETENTION_DAYS=0` keeps everything; you then
expire backups yourself. Copies kept elsewhere (off-site storage) need the
same 35-day expiry there. Data erased in LibreHR stays in older backups
until they expire.

**Schedule.** For a daily backup at 02:00 UTC, add to
`/etc/cron.d/librehr-backup` (adjust the paths):

```cron
0 2 * * * root cd /opt/librehr && BACKUP_AGE_RECIPIENT="age1..." ./infra/scripts/backup.sh /var/backups/librehr >> /var/log/librehr-backup.log 2>&1
```

Copy the archives off the host as well (another machine or object storage):
a backup on the same disk does not survive losing that disk.

## 5. Restoring

> [!CAUTION]
> A restore **drops the LibreHR database and empties the storage volume**,
> then puts the backup in their place. Everything written since the backup
> is lost. Back up the current state first if it may be needed.

1. Make sure `.env` has the **same** `ENVELOPE_MASTER_KEY`,
   `TIME_CHAIN_KEY` and `WEBHOOK_SECRET_KEY` as when the backup was taken.
   On a new host, also bring
   back the database role passwords, and start Postgres first:

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml up -d postgres
   ```

2. Run the restore. For an encrypted archive, point `BACKUP_AGE_IDENTITY` at
   the age key file:

   ```bash
   BACKUP_AGE_IDENTITY=/path/to/librehr-backup.key \
     ./infra/scripts/restore.sh /var/backups/librehr/librehr_backup_20261129T020000Z.tar.age
   ```

   Before changing anything, the script checks the archive checksums, that
   the roles `librehr_owner` and `librehr_app` exist, and that the key
   fingerprints match. If the current database holds any organization, it
   stops and asks for `--force`.

3. It then stops `web`, `worker` and `api`, recreates the database owned by
   `librehr_owner` (`infra/scripts/restore-prepare.sql`), restores the dump
   with `pg_restore --exit-on-error --single-transaction`, and runs
   `infra/scripts/verify-restore.sql`, which fails if an owner, a grant,
   forced row-level security or a `SECURITY DEFINER` permission is wrong.
   Last, it restores the storage volume and starts the application again.

   For an offline verification before starting services, add `--no-start`.
   The restore then leaves `api`, `worker` and `web` stopped; start them with
   `docker compose --env-file .env -f infra/compose/docker-compose.yml up -d api worker web`
   after the checks are complete.

   The old database is dropped **before** the dump is restored. The single
   transaction only means a `pg_restore` error leaves the new database
   empty rather than half-filled; it does not bring the old data back. That
   is why the script asks for `--force` and why you take a backup of the
   current data first. If any step after the drop fails, the script stops
   with `web`, `worker` and `api` stopped and prints what was and was not
   restored; fix the cause and re-run `restore.sh <archive> --force`.

4. Check that `docker compose ... ps` shows every service healthy, that
   `curl -f https://<your domain>/readyz` answers, and that a few employees,
   time records, leave balances and documents look right. On start, the API
   applies any migrations newer than the backup.

`verify-restore.sql` also works on a live database at any time:

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml exec -T postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
  < infra/scripts/verify-restore.sql
```

## 6. Restore drill

A backup is only proven by restoring it. At least every quarter:

1. Restore the latest backup on a separate host, or into a throwaway copy of
   the stack (another compose project, `docker compose -p librehr-drill ...`,
   with its own `.env` holding the **same** keys; set `LIBREHR_COMPOSE` to
   that compose command).
2. Confirm that `restore.sh` completes, `verify-restore.sql` passes and the
   application shows the data.
3. Record the date, the backup used, how long it took and any problem.

The project runs the same drill automatically
(`.github/workflows/nightly-restore-test.yml`): every night, on demand, and on
pull requests to `main` that change `infra/scripts/`, `infra/postgres/` or the
migrations. It builds the production images from the checkout (the build
override, `infra/compose/docker-compose.build.yml`), starts the compose stack with
throwaway secrets and seeds it through the public API
(`infra/scripts/ci/seed-via-api.sh`: the setup wizard with its token, an
employee with an encrypted national id, a clock-in, an uploaded document and a
leave request). It then runs `backup.sh`, destroys the stack and its volumes
(`down -v`), starts an empty Postgres with the same `.env`, runs `restore.sh`
with `--no-start` and starts the web and API. The worker stays stopped until
the table snapshots have been compared. `infra/scripts/ci/verify-drill.sh` then requires
that:

- every table in `public` holds the same rows as before the backup;
- `verify-restore.sql` passes;
- `/readyz` answers through Caddy and the administrator can sign in;
- the document downloads byte for byte;
- the national id decrypts;
- an `audit.verify-chain` run reports the time chain and the audit-log chain
  as `verified`.

The job summary shows row counts only, and the container logs it prints on
failure have the generated secrets removed.

You can run the same scripts against a throwaway stack of your own. Start a
fresh stack under its own compose project, then run, from the repository root:

```bash
export LIBREHR_COMPOSE="docker compose -p librehr-drill --env-file drill.env -f infra/compose/docker-compose.yml"
# Building from source? Append: -f infra/compose/docker-compose.build.yml
./infra/scripts/ci/seed-via-api.sh ./drill-state
./infra/scripts/backup.sh ./drill-backups
$LIBREHR_COMPOSE down -v && $LIBREHR_COMPOSE up -d --wait postgres
./infra/scripts/restore.sh ./drill-backups/librehr_backup_*.tar --no-start
$LIBREHR_COMPOSE up -d --wait postgres api web caddy
./infra/scripts/ci/verify-drill.sh ./drill-state
```

The seed script needs a stack with no organization yet. It reaches the stack
at `https://librehr.localhost` (set `DRILL_DOMAIN` to change it), so set
`DOMAIN` in `drill.env` to the same name. Never point these scripts at a
production stack: `down -v` deletes its volumes.

`pnpm run doctor` (from a source checkout) also connects to `DATABASE_URL`
and fails if a tenant table lacks enabled and forced row-level security. It
prints the host and database, never the password. It cannot reach a compose
deployment's database from the host as is; see
[Checking an install with `pnpm doctor`](self-hosting.md#checking-an-install-with-pnpm-doctor).
