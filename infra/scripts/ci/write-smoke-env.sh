#!/usr/bin/env bash
# Writes the throwaway .env that the CI compose stacks start with: the compose
# smoke test (ci.yml), the smoke test of the published images (images.yml) and
# the nightly backup and restore drill (nightly-restore-test.yml). They share
# this one script so that a variable production starts requiring is added for
# all of them at once (scripts/release/smoke-env.test.ts checks the workflows
# use it and that it covers every variable docker-compose.yml requires).
#
# Usage, from the repository root:
#   ./infra/scripts/ci/write-smoke-env.sh <env_file> <version> <image_prefix> <domain>
#
# Secrets are fresh random values on every run; on GitHub Actions each one is
# masked in the logs.
set -euo pipefail
umask 077

if [ "$#" -ne 4 ]; then
  echo "usage: $0 <env_file> <version> <image_prefix> <domain>" >&2
  exit 2
fi
env_file="$1"
version="$2"
image_prefix="$3"
domain="$4"

mask() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "::add-mask::$1"
  fi
}

{
  echo "LIBREHR_VERSION=${version}"
  echo "LIBREHR_IMAGE_PREFIX=${image_prefix}"
  echo "DOMAIN=${domain}"
  echo "APP_URL=https://${domain}"
  echo "BETTER_AUTH_URL=https://${domain}"
  echo "SMTP_HOST=localhost"
  # No TLS relay runs in CI, and production requires STARTTLS unless told
  # otherwise (SMTP_TLS, audit 30): opt this throwaway local relay out.
  echo "SMTP_TLS=none"
  # No clamd runs in CI. The production guard (D-6) refuses to start with
  # MALWARE_SCANNER=none unless unscanned uploads are acknowledged; these
  # throwaway stacks hold no real documents, so they say so.
  echo "MALWARE_SCAN_UNSCANNED_ACK=true"
} > "${env_file}"

for name in POSTGRES_PASSWORD LIBREHR_OWNER_PASSWORD LIBREHR_APP_PASSWORD LIBREHR_WORKER_PASSWORD; do
  value="$(openssl rand -hex 32)"
  mask "${value}"
  echo "${name}=${value}" >> "${env_file}"
done
for name in BETTER_AUTH_SECRET ENVELOPE_MASTER_KEY SESSION_SECRET TIME_CHAIN_KEY WEBHOOK_SECRET_KEY; do
  value="$(openssl rand -base64 32)"
  mask "${value}"
  echo "${name}=${value}" >> "${env_file}"
done
