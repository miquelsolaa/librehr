# drill-lib.sh: helpers shared by the backup and restore drill scripts
# (seed-via-api.sh, verify-drill.sh). Sourced, not run.
# shellcheck shell=bash

# The compose command, the database helpers and log/die come from the
# operator scripts, so the drill drives the stack exactly as an operator does.
# shellcheck source-path=SCRIPTDIR source=../backup-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/../backup-lib.sh"

# The instance is reached through Caddy, as a browser reaches it. *.localhost
# resolves to loopback and Caddy serves it with its local CA (hence -k).
DRILL_DOMAIN="${DRILL_DOMAIN:-librehr.localhost}"
BASE_URL="https://${DRILL_DOMAIN}"

# Hides a value in GitHub Actions logs; a no-op elsewhere.
mask() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::add-mask::$1"; fi
}

# api METHOD PATH [curl args...]: one API request with the session cookie in
# "$STATE/cookies" (STATE is set by the caller). Prints the body; fails with
# the status and the problem code (never the body, which may hold personal
# data) on any non-2xx answer.
api() {
  local method="$1" path="$2" status
  shift 2
  status="$(curl -sSk --resolve "${DRILL_DOMAIN}:443:127.0.0.1" \
    -b "$STATE/cookies" -c "$STATE/cookies" \
    -X "$method" -o "$STATE/response" -w '%{http_code}' "$@" "${BASE_URL}${path}")"
  case "$status" in
    2??) cat "$STATE/response" ;;
    *)
      die "${method} ${path} answered ${status} ($(json_field code <"$STATE/response" 2>/dev/null || echo 'no problem code'))"
      ;;
  esac
}

# Waits until the API answers /readyz through Caddy: right after start-up
# Caddy may still be issuing its local certificate.
wait_for_api() {
  local deadline=$(($(date +%s) + 120))
  until curl -fsSk --resolve "${DRILL_DOMAIN}:443:127.0.0.1" -o /dev/null "${BASE_URL}/readyz"; do
    [ "$(date +%s)" -lt "$deadline" ] || die "${BASE_URL}/readyz did not answer within 2 minutes"
    sleep 2
  done
}

# api_json METHOD PATH JSON [curl args...]: a JSON request.
api_json() {
  local method="$1" path="$2" body="$3"
  shift 3
  api "$method" "$path" -H 'Content-Type: application/json' --data-binary "$body" "$@"
}

# field NAME: a top-level field of the last API response.
field() { json_field "$1" <"$STATE/response"; }

# json_field NAME: prints a top-level field of the JSON document on stdin.
json_field() {
  python3 -I -c '
import json, sys
value = json.load(sys.stdin)[sys.argv[1]]
print(value if isinstance(value, str) else json.dumps(value))
' "$1"
}

# Prints "table|rows|md5 of every row" for every table in the public schema,
# read as the superuser (no row-level security), sorted by table. Two equal
# snapshots mean the same rows, byte for byte. Hashes and counts only: no
# personal data reaches the CI log.
snapshot_tables() {
  psql_db -tA <<'SQL'
SELECT format(
  'SELECT %L, count(*), md5(coalesce(string_agg(t::text, E''\n'' ORDER BY t::text), '''')) FROM public.%I t',
  tablename, tablename)
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename
\gexec
SQL
}

# save_state NAME VALUE / load_state NAME: small values the verify step needs.
save_state() { printf '%s' "$2" >"$STATE/$1"; }
load_state() {
  [ -s "$STATE/$1" ] || die "missing drill state '$1' (run seed-via-api.sh first)"
  cat "$STATE/$1"
}
