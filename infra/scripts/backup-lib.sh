# backup-lib.sh: helpers shared by backup.sh and restore.sh. Sourced, not run.
# shellcheck shell=bash

# The compose command both scripts drive, run from the repository root.
# Override LIBREHR_COMPOSE when your .env or compose file lives elsewhere
# (it is split on spaces).
read -r -a COMPOSE <<<"${LIBREHR_COMPOSE:-docker compose --env-file .env -f infra/compose/docker-compose.yml}"

# Bumped when the archive layout changes; restore.sh refuses other versions.
# shellcheck disable=SC2034 # used by backup.sh and restore.sh
BACKUP_FORMAT_VERSION=1

log() { printf '[LibreHR %s] %s\n' "$SCRIPT_NAME" "$*" >&2; }
die() {
  log "Error: $*"
  exit 1
}

compose() { "${COMPOSE[@]}" "$@"; }

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# psql as the bootstrap superuser inside the postgres container, on the
# LibreHR database (psql_db) or on the maintenance database with the LibreHR
# database name in the psql variable db_name (psql_maintenance). SQL comes
# from stdin; extra arguments go to psql.
# shellcheck disable=SC2016 # expanded inside the container
psql_db() {
  compose exec -T postgres sh -c \
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q -X "$@"' sh "$@"
}
# shellcheck disable=SC2016 # expanded inside the container
psql_maintenance() {
  compose exec -T postgres sh -c \
    'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -q -X -v db_name="$POSTGRES_DB" "$@"' sh "$@"
}

# Prints NAME=<fingerprint> for ENVELOPE_MASTER_KEY, TIME_CHAIN_KEY and
# WEBHOOK_SECRET_KEY as the api service is configured with them (NAME=unset
# when missing). A fingerprint is the SHA-256 of a fixed label and the key:
# it tells keys apart without revealing them, and the keys never leave the
# container. As in the API, NAME_FILE wins over NAME and its content is
# trimmed. `run` works whether or not the api is up.
key_fingerprints() {
  # shellcheck disable=SC2016 # expanded inside the container, not here
  compose run --rm --no-deps -T --entrypoint sh api -c '
    fp() {
      value="$(printenv "$1" || true)"
      file="$(printenv "$1_FILE" || true)"
      if [ -n "$file" ]; then
        value="$(sed -e "s/^[[:space:]]*//" -e "s/[[:space:]]*\$//" "$file" 2>/dev/null || true)"
      fi
      if [ -z "$value" ]; then echo "$1=unset"; return; fi
      printf "librehr-key-fingerprint:v1:%s" "$value" | sha256sum | sed "s/ .*//; s/^/$1=/"
    }
    fp ENVELOPE_MASTER_KEY
    fp TIME_CHAIN_KEY
    fp WEBHOOK_SECRET_KEY'
}
