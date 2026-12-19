#!/usr/bin/env bash
# LibreHR backup: the database (with owners and grants) and the document
# storage volume, from the production compose stack, in one archive.
#
# Usage, from the repository root (where .env lives):
#   ./infra/scripts/backup.sh [destination_directory]     (default ./backups)
#
# Environment:
#   BACKUP_AGE_RECIPIENT        age public key(s), space-separated: encrypt the
#                               archive (recommended; COMPLIANCE.md section 4).
#   BACKUP_AGE_RECIPIENTS_FILE  file of age recipients, instead of or as well.
#   BACKUP_RETENTION_DAYS       delete this script's archives older than this
#                               many days from the destination (default 35,
#                               COMPLIANCE.md section 5); 0 keeps everything.
#   LIBREHR_COMPOSE             compose command (see backup-lib.sh).
#
# The archive never contains ENVELOPE_MASTER_KEY, TIME_CHAIN_KEY or
# WEBHOOK_SECRET_KEY, only their fingerprints: keep .env backed up separately
# (docs/guides/backup-restore.md).
set -euo pipefail
umask 077

SCRIPT_NAME=backup
# shellcheck source-path=SCRIPTDIR source=backup-lib.sh
. "$(dirname "$0")/backup-lib.sh"

DEST_DIR="${1:-./backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-35}"
[[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || die "BACKUP_RETENTION_DAYS must be a whole number of days"

AGE_ARGS=()
for recipient in ${BACKUP_AGE_RECIPIENT:-}; do AGE_ARGS+=(-r "$recipient"); done
if [ -n "${BACKUP_AGE_RECIPIENTS_FILE:-}" ]; then
  [ -r "$BACKUP_AGE_RECIPIENTS_FILE" ] || die "cannot read BACKUP_AGE_RECIPIENTS_FILE"
  AGE_ARGS+=(-R "$BACKUP_AGE_RECIPIENTS_FILE")
fi
if [ "${#AGE_ARGS[@]}" -gt 0 ] && ! command -v age >/dev/null 2>&1; then
  die "an age recipient is set but the age binary is not installed (https://age-encryption.org)"
fi

mkdir -p "$DEST_DIR"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="librehr_backup_${TIMESTAMP}"
WORK="$(mktemp -d "${DEST_DIR}/.${NAME}.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

json_str() {
  local value="${1//\\/\\\\}"
  printf '"%s"' "${value//\"/\\\"}"
}

log "Dumping the database (custom format, with owners and grants)..."
# As the bootstrap superuser: FORCE ROW LEVEL SECURITY binds librehr_owner,
# so a dump as the owner cannot read the tenant rows.
# shellcheck disable=SC2016 # expanded inside the container
compose exec -T postgres sh -c \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom' >"$WORK/database.dump"

# After the dump: a document uploaded in between is an extra file, never a
# database row pointing at a missing one.
log "Archiving the document storage volume..."
compose run --rm --no-deps -T --entrypoint tar api -C /data/storage -cf - . >"$WORK/storage.tar"

log "Writing the manifest..."
APP_VERSION="$(compose run --rm --no-deps -T --entrypoint node api -p 'require("./apps/api/package.json").version')"
LAST_MIGRATION="$(psql_db -tA -c 'SELECT max(name) FROM librehr_migrations')"
PG_VERSION="$(psql_db -tA -c 'SHOW server_version')"
FINGERPRINTS="$(key_fingerprints)"
fingerprint() { printf '%s\n' "$FINGERPRINTS" | tr -d '\r' | sed -n "s/^$1=//p"; }
{
  printf '{\n'
  printf '  "format": %s,\n' "$BACKUP_FORMAT_VERSION"
  printf '  "createdAt": %s,\n' "$(json_str "$(date -u +%Y-%m-%dT%H:%M:%SZ)")"
  printf '  "appVersion": %s,\n' "$(json_str "$APP_VERSION")"
  printf '  "lastMigration": %s,\n' "$(json_str "$LAST_MIGRATION")"
  printf '  "postgresVersion": %s,\n' "$(json_str "$PG_VERSION")"
  printf '  "keyFingerprints": {\n'
  printf '    "ENVELOPE_MASTER_KEY": %s,\n' "$(json_str "$(fingerprint ENVELOPE_MASTER_KEY)")"
  printf '    "TIME_CHAIN_KEY": %s,\n' "$(json_str "$(fingerprint TIME_CHAIN_KEY)")"
  printf '    "WEBHOOK_SECRET_KEY": %s\n' "$(json_str "$(fingerprint WEBHOOK_SECRET_KEY)")"
  printf '  }\n'
  printf '}\n'
} >"$WORK/manifest.json"
(cd "$WORK" && for f in manifest.json database.dump storage.tar; do
  printf '%s  %s\n' "$(sha256_of "$f")" "$f"
done) >"$WORK/SHA256SUMS"

ARCHIVE="${DEST_DIR}/${NAME}.tar"
tar -C "$WORK" -cf "$WORK/archive.tar" manifest.json SHA256SUMS database.dump storage.tar
if [ "${#AGE_ARGS[@]}" -gt 0 ]; then
  ARCHIVE="${ARCHIVE}.age"
  age "${AGE_ARGS[@]}" -o "$WORK/archive.out" "$WORK/archive.tar"
else
  mv "$WORK/archive.tar" "$WORK/archive.out"
  log "WARNING: this backup is NOT encrypted. It holds personal and special-category"
  log "WARNING: data. Set BACKUP_AGE_RECIPIENT, or keep it only on encrypted storage"
  log "WARNING: (COMPLIANCE.md section 4, docs/guides/backup-restore.md)."
fi
mv "$WORK/archive.out" "$ARCHIVE"
log "Completed: ${ARCHIVE} ($(wc -c <"$ARCHIVE" | tr -d " ") bytes)"

if [ "$RETENTION_DAYS" -gt 0 ]; then
  # Only this script's own archives, only in the destination directory, and
  # only after a new backup succeeded.
  find "$DEST_DIR" -maxdepth 1 -type f -name 'librehr_backup_*.tar*' \
    -mmin +$((RETENTION_DAYS * 1440)) -print -delete |
    while read -r old; do log "Pruned (older than ${RETENTION_DAYS} days): ${old}"; done
fi
