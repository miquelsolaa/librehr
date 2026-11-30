-- 0052_runtime_role_grants_reassert.sql
-- Neutralises the role block of 0015 (sec-db finding 6, decision D12).
--
-- 0015 created librehr_app with a hard-coded development password when the
-- role was missing, and wrapped that block, including every GRANT and the
-- ALTER DEFAULT PRIVILEGES, in an exception handler that swallowed any
-- error. 0015 is never edited (migrations are forward-only), so this
-- migration:
--
-- 1. Re-asserts the runtime grants of librehr_app that 0015 may have
--    silently skipped: USAGE on the public schema, DML on its tables and
--    sequences, and the default privileges for tables the migration role
--    creates later. Tables that later migrations restricted get exactly
--    their restricted set again, and the rest of SELECT, INSERT, UPDATE,
--    DELETE and TRUNCATE is revoked, so the append-only tables (time_events,
--    leave_ledger, audit_log, timesheet_closures) keep refusing UPDATE and
--    DELETE and sso_login_requests stays closed (0049). The table list
--    mirrors 0018, 0025, 0031, 0044, 0045 and 0049.
-- 2. Never creates a role and never sets a password: when librehr_app is
--    missing it raises a WARNING and changes nothing. No error is swallowed.
--
-- librehr_migrations is left alone: the runtime role never needs the
-- migration ledger, and widening or narrowing it is out of scope here.
-- openhr_app (the pre-rename runtime role) is not re-granted anything.
--
-- A migration cannot read or change role passwords without superuser
-- rights, so an install whose librehr_app was created by 0015 may still
-- accept the development password. `pnpm run doctor` checks for that in
-- production, and docs/guides/upgrading.md explains how to rotate it.
-- docs/security/migrations.md has the background.
--
-- Safe to re-run and safe on a populated database: GRANT and REVOKE are
-- idempotent, no rows change, and on an install where 0015 succeeded the
-- privileges end up as they were.
--
-- Rollback: nothing to undo. Every privilege set here is one that earlier
-- migrations already intended.

DO $$
DECLARE
  rel record;
  allowed text[];
  withheld text[];
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    RAISE WARNING 'librehr_app does not exist; runtime grants were not re-asserted. Create it as the bootstrap superuser (infra/postgres/init/00-roles.sh) and re-run the grants of docs/guides/upgrading.md';
    RETURN;
  END IF;

  GRANT USAGE ON SCHEMA public TO librehr_app;

  FOR rel IN
    SELECT c.relname, r.allowed
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN (VALUES
      ('time_events',            ARRAY['SELECT', 'INSERT']),
      ('leave_ledger',           ARRAY['SELECT', 'INSERT']),
      ('audit_log',              ARRAY['SELECT', 'INSERT']),
      ('timesheet_closures',     ARRAY['SELECT', 'INSERT']),
      ('time_event_chain_heads', ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('sso_identities',         ARRAY['SELECT', 'DELETE']),
      ('sso_login_requests',     ARRAY[]::text[]),
      ('time_exports',           ARRAY['SELECT', 'INSERT']),
      ('time_export_files',      ARRAY['SELECT'])
    ) AS r(relname, allowed) ON r.relname = c.relname
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND c.relname <> 'librehr_migrations'
      -- tables that belong to an extension keep their own grants
      AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_depend d
        WHERE d.classid = 'pg_catalog.pg_class'::regclass
          AND d.objid = c.oid
          AND d.deptype = 'e'
      )
    ORDER BY c.relname
  LOOP
    allowed := COALESCE(rel.allowed, ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    withheld := ARRAY(
      SELECT p
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
      WHERE p <> ALL (allowed)
    );
    IF cardinality(allowed) > 0 THEN
      EXECUTE format(
        'GRANT %s ON public.%I TO librehr_app',
        array_to_string(allowed, ', '),
        rel.relname
      );
    END IF;
    IF cardinality(withheld) > 0 THEN
      EXECUTE format(
        'REVOKE %s ON public.%I FROM librehr_app',
        array_to_string(withheld, ', '),
        rel.relname
      );
    END IF;
  END LOOP;

  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO librehr_app;

  -- Tables and sequences that the migration role creates from now on. Later
  -- migrations that restrict a new table narrow these defaults themselves.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO librehr_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO librehr_app;
END $$;
