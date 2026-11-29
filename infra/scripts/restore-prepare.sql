-- restore-prepare.sql: drops and recreates the LibreHR database, laid out as
-- infra/postgres/init/00-roles.sh lays out a fresh install, so pg_restore can
-- put back the owners and grants recorded in the dump. Used by
-- infra/scripts/restore.sh; run as the bootstrap superuser against the
-- maintenance database, with the target name in the psql variable db_name:
--
--   psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -v db_name="$POSTGRES_DB" -f restore-prepare.sql
--
-- DESTRUCTIVE: every row in db_name is lost. restore.sh checks first.
DROP DATABASE IF EXISTS :"db_name" WITH (FORCE);
CREATE DATABASE :"db_name" OWNER librehr_owner;

\connect :"db_name"

ALTER SCHEMA public OWNER TO librehr_owner;
REVOKE ALL ON DATABASE :"db_name" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db_name" TO librehr_app;

-- Created by the superuser, as in 00-roles.sh; the dump's own
-- CREATE EXTENSION IF NOT EXISTS is then a no-op.
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "btree_gist";
