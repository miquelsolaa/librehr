#!/usr/bin/env bash
# Backup and restore drill, step 3: after restore.sh, checks that the restored
# instance is the one seed-via-api.sh seeded, and that it works.
#
# Usage, from the repository root, with the restored stack up and healthy:
#   LIBREHR_COMPOSE="..." ./infra/scripts/ci/verify-drill.sh <state_directory>
#
# Checks, in order (the snapshot first, before anything writes):
#   1. every public table holds the same rows, byte for byte;
#   2. owners, grants and forced row-level security (verify-restore.sql);
#   3. /readyz answers through Caddy;
#   4. the administrator signs in with the seeded password;
#   5. the document downloads byte-identical (storage volume and
#      ENVELOPE_MASTER_KEY restored);
#   6. the encrypted national id decrypts to the seeded value;
#   7. an audit.verify-chain run reports the time chain and the audit-log
#      chain verified
#      (TIME_CHAIN_KEY and the hash chain restored).
set -euo pipefail
umask 077

SCRIPT_NAME=drill-verify
# shellcheck source-path=SCRIPTDIR source=drill-lib.sh
. "$(dirname "$0")/drill-lib.sh"

STATE="${1:?usage: $0 <state_directory>}"
[ -d "$STATE" ] || die "state directory '${STATE}' not found"
rm -f "$STATE/cookies"

# A worker can mutate the outbox between restore and comparison.
running_services="$(compose ps --status running --services)"
if printf '%s\n' "$running_services" | grep -qx worker; then
  die "worker must be stopped before comparing the restored snapshot"
fi
log "1. Comparing every public table with the pre-backup snapshot..."
snapshot_tables >"$STATE/snapshot-after.txt"
if ! diff -u "$STATE/snapshot-before.txt" "$STATE/snapshot-after.txt" >&2; then
  die "the restored tables differ from the backed-up ones (table|rows|md5 above)"
fi
log "   $(wc -l <"$STATE/snapshot-after.txt" | tr -d ' ') tables identical."

# Only start the worker after comparing the backup; it can now retry notices.
compose up -d --wait --wait-timeout 300 worker

log "2. Checking owners, grants and row-level security..."
psql_db <"$(dirname "$0")/../verify-restore.sql"

log "3. Checking readiness through Caddy..."
wait_for_api

log "4. Signing in as the administrator..."
api_json POST /v1/auth/sign-in \
  "$(python3 -I -c 'import json, sys; print(json.dumps({"email": sys.argv[1], "password": sys.argv[2]}))' \
    "$(load_state admin-email)" "$(load_state admin-password)")" >/dev/null

log "5. Downloading the document..."
api GET "/v1/documents/$(load_state document-id)/download" >/dev/null
# The API answers JSON with the decrypted file in base64.
python3 -I -c '
import base64, json, sys
with open(sys.argv[1]) as f:
    data = base64.b64decode(json.load(f)["fileDataBase64"])
with open(sys.argv[2], "wb") as f:
    f.write(data)' "$STATE/response" "$STATE/document.restored"
[ "$(sha256_of "$STATE/document.restored")" = "$(load_state document-sha256)" ] ||
  die "the restored document differs from the uploaded one"

log "6. Decrypting the employee's national id..."
api_json POST "/v1/employees/$(load_state employee-id)/reveal" '{"field":"nationalId"}' >/dev/null
REVEALED="$(field value)"
[ "$REVEALED" = "$(load_state national-id)" ] ||
  die "the restored national id does not decrypt to the seeded value"

log "7. Verifying the time-event and audit-log hash chains (audit.verify-chain)..."
# The worker's own job handler, run once in the worker container with the
# worker's configuration, so the check does not wait for the nightly schedule.
CHAIN_STATUS="$(compose exec -T -w /app/apps/worker worker \
  node --import tsx --input-type=module - "$(load_state org-id)" <<'JS'
import { createDatabaseClient } from "@librehr/db";
import { loadWorkerEnv } from "./src/env.ts";
import { handleAuditVerifyChain } from "./src/queues/audit.verify-chain.ts";

const env = loadWorkerEnv();
const sql = createDatabaseClient(env.RUNTIME_DATABASE_URL);
const quiet = { info() {}, error() {} };
try {
  const report = await handleAuditVerifyChain(
    {
      id: "restore-drill",
      data: {
        organizationId: process.argv[2],
        runDate: new Date().toISOString().slice(0, 10),
      },
    },
    { sql, timeChainKey: env.TIME_CHAIN_KEY, logger: quiet },
  );
  // Counts only: ids and statuses, never personal data.
  process.stderr.write(`${JSON.stringify(report.events)}\n`);
  process.stdout.write(`${report.status}/${report.auditLog.status}\n`);
} finally {
  await sql.end();
}
JS
)"
[ "$CHAIN_STATUS" = "verified/verified" ] ||
  die "time/audit-log chain status after restore: ${CHAIN_STATUS:-none}, expected verified/verified"

log "Restore drill passed: data, grants, storage, keys, time and audit-log chains all restored."
