-- 0051_worker_role_grants.sql
-- Privileges of librehr_worker, the dedicated runtime role for worker job
-- handlers (sec-db finding 1; ADM-005, TIM-006, TIM-002, LEA-002).
--
-- Until now the worker ran its handlers as librehr_owner, which owns every
-- table: it could re-grant itself UPDATE/DELETE on the append-only tables,
-- drop their triggers or turn FORCE ROW LEVEL SECURITY off. librehr_worker is
-- a LOGIN NOSUPERUSER NOBYPASSRLS role that is a member of librehr_app (it
-- inherits exactly what the API may do, RLS included) plus the few worker-only
-- privileges granted here:
--
-- * UPDATE on time_exports and INSERT, DELETE on time_export_files: the export
--   job claims, completes, fails and expires exports. librehr_app keeps SELECT
--   and INSERT on time_exports and SELECT on time_export_files (0045), so the
--   API still cannot forge an export file or flip an export's status.
-- * EXECUTE on librehr_scheduler_organizations() (0035) and
--   librehr_queued_time_exports(integer) (0045), the worker's only two
--   cross-tenant reads. Both are SECURITY DEFINER and run as their owner.
--   librehr_owner keeps EXECUTE while workers still connect as the owner.
--
-- Nothing here grants UPDATE, DELETE or TRUNCATE on time_events, leave_ledger
-- or audit_log, no role gains BYPASSRLS, and no RLS policy changes.
--
-- The role itself cannot be created here: migrations run as librehr_owner,
-- which is NOCREATEROLE and cannot grant membership in librehr_app either.
-- infra/postgres/init/00-roles.sh creates it on fresh installs and
-- infra/scripts/create-worker-role.sh on existing ones, both as the bootstrap
-- superuser. Hence the grants live in librehr_grant_worker_privileges():
-- this migration calls it when the role already exists, and
-- create-worker-role.sh calls it after creating the role, so the order of the
-- two steps does not matter. A later migration that gives the worker a new
-- privilege redefines this function and calls it the same way.
--
-- Safe to re-run: GRANT and CREATE OR REPLACE are idempotent, and without
-- librehr_worker the migration only defines the function.
--
-- Rollback (forward-only in practice): REVOKE the grants below from
-- librehr_worker and DROP FUNCTION public.librehr_grant_worker_privileges().

CREATE OR REPLACE FUNCTION public.librehr_grant_worker_privileges()
RETURNS boolean
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_worker') THEN
    RETURN false;
  END IF;

  GRANT UPDATE ON public.time_exports TO librehr_worker;
  GRANT INSERT, DELETE ON public.time_export_files TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_scheduler_organizations() TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_queued_time_exports(integer) TO librehr_worker;

  -- Everything else comes from librehr_app. Membership is granted by the
  -- bootstrap scripts (only a role with CREATEROLE may grant it); flag an
  -- install where it is missing instead of failing the migration.
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    RAISE WARNING 'librehr_app does not exist; librehr_worker has only its worker-only grants';
  ELSIF NOT pg_catalog.pg_has_role('librehr_worker', 'librehr_app', 'USAGE') THEN
    RAISE WARNING 'librehr_worker does not inherit librehr_app; run infra/scripts/create-worker-role.sh as the bootstrap superuser';
  END IF;
  RETURN true;
END
$$;

-- Only the owner (and the bootstrap superuser, from create-worker-role.sh)
-- runs it.
REVOKE ALL ON FUNCTION public.librehr_grant_worker_privileges() FROM PUBLIC;

DO $$
BEGIN
  -- When migrations run as another role (e.g. the bootstrap superuser on an
  -- older install), hand the function to the owner (pattern of 0035).
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_owner')
     AND current_user <> 'librehr_owner'
     AND pg_catalog.pg_has_role(current_user, 'librehr_owner', 'MEMBER') THEN
    ALTER FUNCTION public.librehr_grant_worker_privileges() OWNER TO librehr_owner;
  END IF;
END $$;

SELECT public.librehr_grant_worker_privileges();

COMMENT ON FUNCTION public.librehr_grant_worker_privileges() IS
  'Grants librehr_worker its worker-only privileges (0051). Returns false when the role does not exist yet; infra/scripts/create-worker-role.sh calls it again after creating the role.';
