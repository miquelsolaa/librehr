# Upgrading LibreHR

This guide covers moving an existing LibreHR installation to a newer release.
v1.0 is the first release, so there is no earlier version to upgrade from; to
install it, follow [Self-Hosting](self-hosting.md). Each later release lists
what an operator must do in the `Upgrade notes` group of its section in
`CHANGELOG.md`.

All LibreHR database migrations are forward-only and designed to be safe on
populated production databases. Most need no downtime; a release's upgrade
notes call out the ones that need the API stopped or a quiet window.

## Standard upgrade workflow

1. **Create a fresh pre-upgrade backup** (database and document storage; see
   [Backup and Restore](backup-restore.md)):

   ```bash
   ./infra/scripts/backup.sh /var/backups/librehr
   ```

2. **Read the release notes** of every version between yours and the new one
   (`CHANGELOG.md` or the GitHub Release), in particular their
   `Upgrade notes`. Some upgrades need new configuration, the API stopped or a
   quiet window.

3. **Update the checkout** (compose file, Caddyfile, scripts) to the new
   release, and set the new version in `.env`. The version below is a
   placeholder; use an actual published tag and image version:

   ```bash
   git fetch --tags && git checkout vX.Y.Z
   # in .env:
   LIBREHR_VERSION=X.Y.Z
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

## Migration safety

- **Locks.** Each migration runs in one transaction, so indexes are built
  without `CONCURRENTLY` and constraint changes hold their table lock until
  the migration commits. Writes to that table wait meanwhile (reads usually
  do not). On small installations this takes moments; when the upgrade notes
  mention a lock on a large table, upgrade in a quiet window, outside working
  hours.
- **Replicas.** Roll out the new API to every replica, and the matching web
  and worker images, together. An older replica can keep serving with
  assumptions the new schema or code no longer holds.
- **Worker grants.** The bundled compose file creates `librehr_worker` before
  the first migration. If you created it yourself after migrating, re-run
  `infra/scripts/create-worker-role.sh` after each upgrade (or
  `SELECT librehr_grant_worker_privileges();`) so it gets the
  grants of new migrations; see
  [Database roles and passwords](self-hosting.md#database-roles-and-passwords).
- **Never edit or re-run an applied migration by hand.** Forward-only means a
  fix ships as a new migration.

## Rolling back

Migrations are forward-only and have no down scripts. To undo an upgrade,
stop the stack, restore the backup taken in step 1 with
`infra/scripts/restore.sh` ([Backup and Restore](backup-restore.md)), and
start the previous release (its `LIBREHR_VERSION` and checkout). Data entered
since the upgrade is lost, and an earlier release cannot read values that a
newer release encrypted in a newer format, so do not point an older release at
an upgraded database.

## Messages that point to this guide

Some start-up and doctor messages name this guide. Their fixes live in the
self-hosting guide:

- **"Storage directory is not writable by the API user"**: the document
  storage directory or volume is not owned by the API user; see
  [Document storage](self-hosting.md#document-storage).
- **"WORKER_DATABASE_URL is required"**, **"librehr_worker does not exist"**,
  or doctor reporting a role that accepts the development password: see
  [Database roles and passwords](self-hosting.md#database-roles-and-passwords).
- **"pg-boss queue has an unexpected policy"**: a queue was created with
  another policy than the worker expects, which a database created by the
  bundled worker never has. Stop whatever enqueues to it, wait until
  `SELECT state, count(*) FROM pgboss.job WHERE name = '<queue>' GROUP BY state;`
  shows only `completed`, `cancelled` or `failed` rows, stop the worker,
  delete the queue (this deletes its job rows) and start the worker, which
  recreates it:

  ```bash
  docker compose --env-file .env -f infra/compose/docker-compose.yml stop worker
  docker compose --env-file .env -f infra/compose/docker-compose.yml run --rm -w /app/apps/worker worker \
    node --input-type=module -e "import { PgBoss } from 'pg-boss'; const b = new PgBoss({ connectionString: process.env.DATABASE_MIGRATION_URL, schema: 'pgboss' }); await b.start(); await b.deleteQueue(process.argv[1]); await b.stop();" '<queue>'
  docker compose --env-file .env -f infra/compose/docker-compose.yml up -d worker
  ```
