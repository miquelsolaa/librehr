#!/usr/bin/env bash
# LibreHR restore: puts back an archive written by backup.sh (database with
# owners and grants, plus the document storage volume) into the production
# compose stack.
#
# Usage, from the repository root (where .env lives):
#   ./infra/scripts/restore.sh <librehr_backup_*.tar[.age]> [--force] [--no-start]
#
# DESTRUCTIVE: the LibreHR database is dropped and recreated, and the storage
# volume is emptied. The script refuses when the database holds any
# organization unless --force is given.
#
# Environment:
#   BACKUP_AGE_IDENTITY  age identity (private key) file, for .age archives.
#   LIBREHR_COMPOSE      compose command (see backup-lib.sh).
#
# The postgres service must be running. Its roles come from
# infra/postgres/init/00-roles.sh; the api service's ENVELOPE_MASTER_KEY,
# TIME_CHAIN_KEY and WEBHOOK_SECRET_KEY must be the ones the backup was taken
# with (checked against the fingerprints in the manifest).
set -euo pipefail
umask 077

SCRIPT_NAME=restore
SCRIPTS_DIR="$(dirname "$0")"
# shellcheck source-path=SCRIPTDIR source=backup-lib.sh
. "$SCRIPTS_DIR/backup-lib.sh"

ARCHIVE=""
FORCE=0
START_SERVICES=1
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --no-start) START_SERVICES=0 ;;
    -*) die "unknown option: $arg" ;;
    *) [ -z "$ARCHIVE" ] || die "only one archive can be restored"; ARCHIVE="$arg" ;;
  esac
done
[ -n "$ARCHIVE" ] || die "usage: $0 <librehr_backup_*.tar[.age]> [--force] [--no-start]"
[ -f "$ARCHIVE" ] || die "archive '${ARCHIVE}' not found"

# Decrypted data stays next to the archive (same storage, same protection),
# not in a shared /tmp.
WORK="$(mktemp -d "$(dirname "$ARCHIVE")/.librehr_restore.XXXXXX")"

# Which destructive step the script reached, so a failure says what state
# the instance was left in and how to retry.
STAGE=""
on_exit() {
  local status=$?
  rm -rf "$WORK"
  [ "$status" -ne 0 ] || return 0
  case "$STAGE" in
    stopped)
      log "FAILED with web, worker and api stopped; the database and storage were not changed."
      log "Start them again with: ${COMPOSE[*]} up -d api worker web" ;;
    database)
      log "FAILED after the database was dropped: it is now empty (or only partly verified), and the storage volume was NOT restored. web, worker and api are stopped."
      log "Fix the cause, then retry: $0 ${ARCHIVE} --force (or restore your newer backup the same way)." ;;
    storage)
      log "FAILED while restoring the storage volume: the database is restored, but documents may be missing. web, worker and api are stopped."
      log "Retry: $0 ${ARCHIVE} --force" ;;
  esac
  return 0
}
trap on_exit EXIT

# 1. Unpack and check the archive before touching anything.
case "$ARCHIVE" in
  *.age)
    command -v age >/dev/null 2>&1 || die "the age binary is needed to decrypt ${ARCHIVE}"
    [ -r "${BACKUP_AGE_IDENTITY:-}" ] || die "set BACKUP_AGE_IDENTITY to the age identity file"
    age -d -i "$BACKUP_AGE_IDENTITY" -o "$WORK/archive.tar" "$ARCHIVE"
    ;;
  *) cp "$ARCHIVE" "$WORK/archive.tar" ;;
esac
tar -C "$WORK" -xf "$WORK/archive.tar" manifest.json SHA256SUMS database.dump storage.tar
rm -f "$WORK/archive.tar"

while read -r expected file; do
  case "$file" in manifest.json | database.dump | storage.tar) ;; *) die "unexpected entry in SHA256SUMS" ;; esac
  [ "$(sha256_of "$WORK/$file")" = "$expected" ] || die "checksum mismatch for ${file}: the archive is damaged"
done <"$WORK/SHA256SUMS"
[ "$(grep -c '  ' "$WORK/SHA256SUMS")" -eq 3 ] || die "SHA256SUMS must list three files"
grep -q "\"format\": ${BACKUP_FORMAT_VERSION}," "$WORK/manifest.json" ||
  die "unsupported backup format (expected ${BACKUP_FORMAT_VERSION})"
manifest_value() { sed -n "s/^ *\"$1\": \"\\(.*\\)\",\\{0,1\\}$/\\1/p" "$WORK/manifest.json"; }
log "Archive OK: taken $(manifest_value createdAt), LibreHR $(manifest_value appVersion), last migration $(manifest_value lastMigration)."

# 2. The target: Postgres up, roles present, the same keys.
printf 'SELECT 1;\n' | psql_maintenance -tA >/dev/null ||
  die "cannot reach the postgres service; start it with: ${COMPOSE[*]} up -d postgres"
ROLES="$(printf "SELECT count(*) FROM pg_roles WHERE rolname IN ('librehr_owner', 'librehr_app');\n" | psql_maintenance -tA)"
[ "$ROLES" = "2" ] || die "roles librehr_owner and librehr_app are missing (infra/postgres/init/00-roles.sh creates them on a new volume)"

CURRENT="$(key_fingerprints | tr -d '\r')"
for key in ENVELOPE_MASTER_KEY TIME_CHAIN_KEY WEBHOOK_SECRET_KEY; do
  current="$(printf '%s\n' "$CURRENT" | sed -n "s/^${key}=//p")"
  if [ -z "$current" ] || [ "$current" = unset ]; then die "${key} is not set for the api service"; fi
  [ "$current" = "$(manifest_value "$key")" ] ||
    die "${key} differs from the key this backup was taken with. Restoring would leave data unreadable or unverifiable: put the original ${key} in .env first."
done
log "Key fingerprints match the backup."

# 3. Refuse to overwrite a database in use, unless told to.
DB_EXISTS="$(printf "SELECT count(*) FROM pg_database WHERE datname = :'db_name';\n" | psql_maintenance -tA)"
ORGS=0
if [ "$DB_EXISTS" = "1" ] && [ -n "$(psql_db -tA -c "SELECT to_regclass('public.organizations')")" ]; then
  ORGS="$(psql_db -tA -c 'SELECT count(*) FROM organizations')"
fi
if [ "$ORGS" != "0" ]; then
  log "The current database holds ${ORGS} organization(s). Restoring DROPS it and empties the storage volume."
  [ "$FORCE" = 1 ] || die "refusing to overwrite existing data; take a backup of it first, then re-run with --force"
fi

# 4. Restore.
log "Stopping web, worker and api..."
STAGE=stopped
compose stop web worker api
log "Recreating the database..."
STAGE=database
psql_maintenance <"$SCRIPTS_DIR/restore-prepare.sql"
# The old database is gone from here on: a pg_restore error rolls back only
# the restore and leaves the new database empty. The --force guard and the
# advice to back up first are the safety net.
log "Restoring the dump (one transaction; an error leaves the new database empty)..."
# shellcheck disable=SC2016 # expanded inside the container
compose exec -T postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error --single-transaction' <"$WORK/database.dump"
log "Verifying owners, grants and row-level security..."
psql_db <"$SCRIPTS_DIR/verify-restore.sql"
log "Restoring the document storage volume..."
STAGE=storage
# shellcheck disable=SC2016 # expanded inside the container
compose run --rm --no-deps -T --user root --entrypoint sh api -c \
  'find /data/storage -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar -C /data/storage -xf - && chown -R librehr:nodejs /data/storage' \
  <"$WORK/storage.tar"

STAGE=""
if [ "$START_SERVICES" = 1 ]; then
  log "Starting api, worker and web..."
  compose up -d api worker web
  log "Restore complete. Check ${COMPOSE[*]} ps, sign in, and compare a few records."
else
  log "Restore complete with api, worker and web stopped. Start them with: ${COMPOSE[*]} up -d api worker web"
fi
