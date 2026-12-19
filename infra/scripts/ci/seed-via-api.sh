#!/usr/bin/env bash
# Backup and restore drill, step 1: seeds a fresh production compose stack
# through its public API, the way an operator and their staff would, and
# records what the verify step compares after the restore.
#
# Usage, from the repository root, with the stack up and healthy:
#   LIBREHR_COMPOSE="docker compose -p <project> --env-file <file> -f infra/compose/docker-compose.yml [-f infra/compose/docker-compose.build.yml]" \
#     ./infra/scripts/ci/seed-via-api.sh <state_directory>
#
# Seeds: the first-run wizard (with the setup token), an employee with an
# encrypted national id, a clock-in, an uploaded document and a leave request.
# Every value is synthetic. The state directory receives the admin password,
# ids, the document checksum and a table snapshot; keep it private (0700).
set -euo pipefail
umask 077

SCRIPT_NAME=drill-seed
# shellcheck source-path=SCRIPTDIR source=drill-lib.sh
. "$(dirname "$0")/drill-lib.sh"

STATE="${1:?usage: $0 <state_directory>}"
mkdir -p "$STATE"

wait_for_api

log "Reading the setup token from the api container..."
SETUP_TOKEN="$(compose exec -T api node --import tsx apps/api/src/cli/setup-token.ts)"
mask "$SETUP_TOKEN"

ADMIN_EMAIL="drill-admin@example.test"
ADMIN_PASSWORD="$(openssl rand -hex 16)"
mask "$ADMIN_PASSWORD"
save_state admin-email "$ADMIN_EMAIL"
save_state admin-password "$ADMIN_PASSWORD"

log "Running the first-run setup wizard..."
SETUP_BODY="$(python3 -I -c '
import json, sys
print(json.dumps({
    "orgName": "Drill Org",
    "orgSlug": "drill-org",
    "adminName": "Drill Admin",
    "adminEmail": sys.argv[1],
    "adminPassword": sys.argv[2],
    "defaultLocale": "en",
    "timezone": "Europe/Madrid",
    "legalEntityName": "Drill Org SL",
    "legalEntityCif": "B00000000",
    "locationName": "Head office",
    "locationCity": "Girona",
    "locationRegion": "Catalonia",
}))' "$ADMIN_EMAIL" "$ADMIN_PASSWORD")"
api_json POST /v1/org/setup-wizard "$SETUP_BODY" -H "X-Setup-Token: ${SETUP_TOKEN}" >/dev/null
ORG_ID="$(field organizationId)"
save_state org-id "$ORG_ID"

log "Signing in as the administrator..."
api_json POST /v1/auth/sign-in \
  "$(python3 -I -c 'import json, sys; print(json.dumps({"email": sys.argv[1], "password": sys.argv[2]}))' \
    "$ADMIN_EMAIL" "$ADMIN_PASSWORD")" >/dev/null

log "Creating an employee with an encrypted national id..."
api GET /v1/org/departments >/dev/null
DEPARTMENT_ID="$(python3 -I -c '
import json, sys
body = json.load(open(sys.argv[1]))
items = body if isinstance(body, list) else body.get("items", body.get("data", []))
print(items[0]["id"])' "$STATE/response")"
# A synthetic DNI with a valid check letter (00000000 -> T).
NATIONAL_ID="00000000T"
save_state national-id "$NATIONAL_ID"
api_json POST /v1/employees "$(python3 -I -c '
import json, sys
print(json.dumps({
    "firstName": "Drill",
    "lastName": "Employee",
    "email": "drill-employee@example.test",
    "departmentId": sys.argv[1],
    "jobTitle": "Tester",
    "nationalId": sys.argv[2],
}))' "$DEPARTMENT_ID" "$NATIONAL_ID")" >/dev/null
EMPLOYEE_ID="$(field id)"
save_state employee-id "$EMPLOYEE_ID"

log "Clocking in (a hash-chained time event)..."
api_json POST /v1/time/clock '{"eventType":"clock_in"}' >/dev/null

log "Uploading a document (encrypted on the storage volume)..."
# A small file of random bytes behind a PDF header: the restored copy must
# come back byte for byte.
{
  printf '%%PDF-1.4\n'
  openssl rand 4096
} >"$STATE/document.pdf"
save_state document-sha256 "$(sha256_of "$STATE/document.pdf")"
DOCUMENT_BODY="$(python3 -I -c '
import base64, json, sys
with open(sys.argv[1], "rb") as f:
    data = base64.b64encode(f.read()).decode()
print(json.dumps({
    "employeeId": sys.argv[2],
    "title": "Drill document",
    "category": "other",
    "filename": "drill.pdf",
    "mimeType": "application/pdf",
    "fileDataBase64": data,
}))' "$STATE/document.pdf" "$EMPLOYEE_ID")"
api_json POST /v1/documents "$DOCUMENT_BODY" >/dev/null
DOCUMENT_ID="$(field id)"
save_state document-id "$DOCUMENT_ID"

log "Requesting leave for the employee..."
# Leave needs the department's coverage policy (LEA-007); 0 % never blocks.
api_json PUT "/v1/org/departments/${DEPARTMENT_ID}/coverage" '{"minPresencePercent":0}' >/dev/null
api_json POST /v1/leave/types \
  '{"name":"Drill unpaid leave","code":"DRILL","isPaid":false,"requiresApproval":true}' >/dev/null
LEAVE_TYPE_ID="$(field id)"
# Two weeks ahead, on a Wednesday that is not a fixed Spanish national
# holiday: the statutory fallback calendar makes those zero days.
LEAVE_DATE="$(python3 -I -c '
import datetime
d = datetime.date.today() + datetime.timedelta(days=14)
d += datetime.timedelta(days=(2 - d.weekday()) % 7)
fixed = {"01-01", "01-06", "05-01", "08-15", "10-12", "11-01", "12-06", "12-08", "12-25"}
while d.strftime("%m-%d") in fixed:
    d += datetime.timedelta(days=7)
print(d)')"
api_json POST /v1/leave/requests "$(python3 -I -c '
import json, sys
print(json.dumps({
    "employeeId": sys.argv[1],
    "leaveTypeId": sys.argv[2],
    "startDate": sys.argv[3],
    "endDate": sys.argv[3],
}))' "$EMPLOYEE_ID" "$LEAVE_TYPE_ID" "$LEAVE_DATE")" >/dev/null

# The worker can retry queued mail while the dump is being made. Quiesce it
# before both snapshots so the comparison checks the same database state.
log "Stopping the worker before the snapshot and backup..."
compose stop worker
log "Recording the table snapshot the restore must reproduce..."
snapshot_tables >"$STATE/snapshot-before.txt"
for table in organizations employees time_events documents leave_requests; do
  grep -q "^${table}|[1-9]" "$STATE/snapshot-before.txt" || die "seeding left ${table} empty"
done
log "Seeded $(wc -l <"$STATE/snapshot-before.txt" | tr -d ' ') tables."
