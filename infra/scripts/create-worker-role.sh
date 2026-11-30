#!/bin/sh
# create-worker-role.sh: creates or repairs the librehr_worker role on an
# existing install. Fresh installs get it from infra/postgres/init/00-roles.sh.
#
# librehr_worker is the worker's runtime role for job handlers: LOGIN
# NOSUPERUSER NOBYPASSRLS NOINHERIT, a member of librehr_app (inherited, but
# no SET ROLE), plus the worker-only grants of migration 0051. Migrations run
# as librehr_owner, which is NOCREATEROLE, so this step needs the bootstrap
# superuser. Idempotent: it re-applies the attributes, the password and the
# grants every time it runs, and it works before or after migration 0051.
#
# Run it as the bootstrap superuser with LIBREHR_WORKER_PASSWORD set (hex,
# `openssl rand -hex 32`). With the production compose file, after adding
# LIBREHR_WORKER_PASSWORD to .env:
#
#   docker compose --env-file .env -f infra/compose/docker-compose.yml up -d postgres
#   docker compose --env-file .env -f infra/compose/docker-compose.yml exec -T postgres \
#     sh -s < infra/scripts/create-worker-role.sh
#
# Elsewhere, point the standard libpq variables (PGHOST, PGUSER, PGDATABASE,
# ...) at the database. The password travels as a psql variable, so it is
# never interpolated into SQL by the shell nor printed.
set -eu

: "${LIBREHR_WORKER_PASSWORD:?LIBREHR_WORKER_PASSWORD must be set}"

librehr_user="${PGUSER:-${POSTGRES_USER:-postgres}}"
librehr_db="${PGDATABASE:-${POSTGRES_DB:-$librehr_user}}"

psql -v ON_ERROR_STOP=1 \
  --username "$librehr_user" \
  --dbname "$librehr_db" \
  -v worker_password="$LIBREHR_WORKER_PASSWORD" \
  -v db_name="$librehr_db" <<'SQL'
BEGIN;

SELECT 'CREATE ROLE librehr_worker'
WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_worker')
\gexec
ALTER ROLE librehr_worker WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD :'worker_password';
-- NOINHERIT on the role, INHERIT on this one grant: the worker gets
-- librehr_app's privileges and nothing from any other membership. Fails if
-- librehr_app is missing (see docs/guides/upgrading.md).
GRANT librehr_app TO librehr_worker WITH INHERIT TRUE, SET FALSE;
GRANT CONNECT ON DATABASE :"db_name" TO librehr_worker;

-- Worker-only grants, once migration 0051 has defined them; otherwise 0051
-- applies them itself when it runs.
SELECT CASE
  WHEN to_regprocedure('public.librehr_grant_worker_privileges()') IS NULL
    THEN 'SELECT ''migration 0051 not applied yet: it grants the worker privileges when it runs'' AS note'
  ELSE 'SELECT public.librehr_grant_worker_privileges() AS worker_privileges_granted'
END
\gexec

COMMIT;
SQL
