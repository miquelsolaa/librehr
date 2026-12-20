-- verify-restore.sql: checks that a LibreHR database kept the ownership,
-- grants and row-level security its migrations set up. infra/scripts/restore.sh
-- runs it after every restore; it also works on any live database:
--
--   docker compose --env-file .env -f infra/compose/docker-compose.yml exec -T postgres \
--     sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
--     < infra/scripts/verify-restore.sql
--
-- A dump taken with --no-owner/--no-privileges (or restored as another user)
-- loses these silently: objects end up owned by the restoring user, the
-- runtime role librehr_app loses its grants, and SECURITY DEFINER functions
-- become executable by PUBLIC. Run it as a superuser. It changes nothing and
-- raises an error listing every problem found.
DO $verify$
DECLARE
  problems text[] := '{}';
  item text;
  owner_role constant name := 'librehr_owner';
  app_role constant name := 'librehr_app';
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = owner_role)
     OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname = app_role) THEN
    RAISE EXCEPTION 'verify-restore: roles % and % must exist (infra/postgres/init/00-roles.sh)',
      owner_role, app_role;
  END IF;

  IF to_regclass('public.librehr_migrations') IS NULL THEN
    problems := problems || 'public.librehr_migrations is missing: not a LibreHR database'::text;
  END IF;

  -- 1. The owner role owns the database, the LibreHR schemas and every object
  --    in them (extension members excepted: the superuser creates extensions).
  IF (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> owner_role THEN
    problems := problems || format('database %s is not owned by %s', current_database(), owner_role);
  END IF;

  FOR item IN
    SELECT format('schema %s is owned by %s', nspname, pg_get_userbyid(nspowner))
    FROM pg_namespace
    WHERE nspname IN ('public', 'pgboss') AND pg_get_userbyid(nspowner) <> owner_role
  LOOP
    problems := problems || item;
  END LOOP;

  FOR item IN
    SELECT format('%s.%s is owned by %s', n.nspname, c.relname, pg_get_userbyid(c.relowner))
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'pgboss')
      AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
      AND pg_get_userbyid(c.relowner) <> owner_role
      AND NOT EXISTS (
        SELECT FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    ORDER BY 1
  LOOP
    problems := problems || item;
  END LOOP;

  FOR item IN
    SELECT format('function %s.%s is owned by %s', n.nspname, p.proname, pg_get_userbyid(p.proowner))
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'pgboss')
      AND pg_get_userbyid(p.proowner) <> owner_role
      AND NOT EXISTS (
        SELECT FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    ORDER BY 1
  LOOP
    problems := problems || item;
  END LOOP;

  -- 2. Every tenant table (one with organization_id) has row-level security
  --    enabled and forced, so even the owner role is bound by it. sessions is
  --    global by design (migration 0019): the API reads it only through
  --    SECURITY DEFINER lookups. sso_login_requests has forced RLS since 0049.
  FOR item IN
    SELECT format('table %s has organization_id but row-level security is not enabled and forced', c.relname)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname <> 'sessions'
      AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
    ORDER BY 1
  LOOP
    problems := problems || item;
  END LOOP;

  -- 3. The runtime role can connect and reach the tenant tables...
  IF NOT has_database_privilege(app_role, current_database(), 'CONNECT') THEN
    problems := problems || format('%s cannot connect to %s', app_role, current_database());
  END IF;
  IF EXISTS (
    SELECT FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
    WHERE d.datname = current_database() AND a.grantee = 0 AND a.privilege_type = 'CONNECT'
  ) THEN
    problems := problems || format('PUBLIC can connect to %s', current_database());
  END IF;
  IF NOT has_schema_privilege(app_role, 'public', 'USAGE') THEN
    problems := problems || format('%s has no USAGE on schema public', app_role);
  END IF;
  FOR item IN
    SELECT format('%s cannot SELECT from %s', app_role, c.relname)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      -- 0049: reached only through SECURITY DEFINER functions (checked below).
      AND c.relname <> 'sso_login_requests'
      -- 0057 (TEN-1): sessions is reached only through functions as well.
      AND c.relname <> 'sessions'
      -- 0077/0078/0079: the API inserts outbox messages and triggers
      -- maintain audit links; none is directly readable by the API role.
      AND c.relname NOT IN ('notice_email_outbox', 'audit_chain_links', 'webhook_delivery_outbox')
      AND NOT has_table_privilege(app_role, c.oid, 'SELECT')
    ORDER BY 1
  LOOP
    problems := problems || item;
  END LOOP;
  IF to_regclass('public.sso_login_requests') IS NOT NULL
     AND has_table_privilege(app_role, 'public.sso_login_requests', 'SELECT') THEN
    problems := problems || format('%s can SELECT from sso_login_requests directly (migration 0049 revokes it)', app_role);
  END IF;
  IF to_regclass('public.sessions') IS NOT NULL
     AND (has_table_privilege(app_role, 'public.sessions', 'SELECT')
       OR has_table_privilege(app_role, 'public.sessions', 'INSERT')
       OR has_table_privilege(app_role, 'public.sessions', 'UPDATE')
       OR has_table_privilege(app_role, 'public.sessions', 'DELETE')) THEN
    problems := problems || format('%s has direct privileges on sessions (migration 0057 revokes them)', app_role);
  END IF;

  FOR item IN
    SELECT format('%s can %s from %s directly', app_role, t.priv, t.tbl)
    FROM (VALUES
      ('audit_chain_links', 'SELECT'), ('audit_chain_links', 'INSERT'),
      ('audit_chain_links', 'UPDATE'), ('audit_chain_links', 'DELETE'),
      ('audit_chain_links', 'TRUNCATE'), ('notice_email_outbox', 'SELECT'),
      ('notice_email_outbox', 'UPDATE'), ('notice_email_outbox', 'DELETE'),
      ('notice_email_outbox', 'TRUNCATE'), ('webhook_delivery_outbox', 'SELECT'),
      ('webhook_delivery_outbox', 'UPDATE'), ('webhook_delivery_outbox', 'DELETE'),
      ('webhook_delivery_outbox', 'TRUNCATE')
    ) AS t(tbl, priv)
    WHERE to_regclass('public.' || t.tbl) IS NOT NULL
      AND has_table_privilege(app_role, ('public.' || t.tbl)::regclass, t.priv)
  LOOP
    problems := problems || item;
  END LOOP;
  IF to_regclass('public.notice_email_outbox') IS NOT NULL
     AND NOT has_table_privilege(app_role, 'public.notice_email_outbox', 'INSERT') THEN
    problems := problems || format('%s cannot INSERT into notice_email_outbox', app_role);
  END IF;
  IF to_regclass('public.webhook_delivery_outbox') IS NOT NULL
     AND NOT has_table_privilege(app_role, 'public.webhook_delivery_outbox', 'INSERT') THEN
    problems := problems || format('%s cannot INSERT into webhook_delivery_outbox', app_role);
  END IF;

  -- 4. ...but cannot rewrite the append-only tables.
  FOR item IN
    SELECT format('%s has %s on append-only table %s', app_role, t.priv, t.tbl)
    FROM (VALUES
      ('time_events', 'UPDATE'), ('time_events', 'DELETE'), ('time_events', 'TRUNCATE'),
      ('leave_ledger', 'UPDATE'), ('leave_ledger', 'DELETE'), ('leave_ledger', 'TRUNCATE'),
      ('audit_log', 'UPDATE'), ('audit_log', 'DELETE'), ('audit_log', 'TRUNCATE'),
      ('timesheet_closures', 'UPDATE'), ('timesheet_closures', 'DELETE'), ('timesheet_closures', 'TRUNCATE'),
      ('time_exports', 'UPDATE'), ('time_exports', 'DELETE'), ('time_exports', 'TRUNCATE'),
      ('time_export_files', 'INSERT'), ('time_export_files', 'UPDATE'), ('time_export_files', 'DELETE'),
      ('time_event_chain_heads', 'DELETE'), ('time_event_chain_heads', 'TRUNCATE')
    ) AS t(tbl, priv)
    WHERE to_regclass('public.' || t.tbl) IS NOT NULL
      AND has_table_privilege(app_role, ('public.' || t.tbl)::regclass, t.priv)
    ORDER BY 1
  LOOP
    problems := problems || item;
  END LOOP;

  -- 5. No SECURITY DEFINER function is executable by PUBLIC (a missing ACL
  --    means the default, which grants EXECUTE to PUBLIC).
  FOR item IN
    SELECT format('SECURITY DEFINER function %s.%s is executable by PUBLIC', n.nspname, p.proname)
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'pgboss') AND p.prosecdef
      AND EXISTS (
        SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
    ORDER BY 1
  LOOP
    problems := problems || item;
  END LOOP;

  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'verify-restore: % problem(s) found in %', cardinality(problems), current_database()
      USING DETAIL = array_to_string(problems[1:500], E'\n');
  END IF;
  RAISE NOTICE 'verify-restore: ownership, grants and row-level security of % look correct', current_database();
END
$verify$;
