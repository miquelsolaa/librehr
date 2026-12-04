-- 0053_retention_audit_log_purge.sql
-- ADM-005 (issue #193): purge audit_log entries past the retention period.
--
-- Until now retention was report-only (0042). This migration adds the first
-- delete path, for audit_log only, behind three gates that are all closed by
-- default, because the periods are still pending counsel (COMPLIANCE.md
-- section 5):
--
-- 1. retention_policies.enforcement_enabled (new, default false): the
--    organization switches enforcement on per category. The function below
--    re-checks it in the database and never trusts the caller.
-- 2. RETENTION_ENFORCEMENT_ENABLED (worker env, default false): the instance
--    allows enforcement at all.
-- 3. A dry-run payload enforces nothing.
--
-- How the delete is allowed without weakening the append-only guarantees:
--
-- * The runtime roles keep no DELETE on audit_log (0018, 0052). The only
--   delete path is librehr_retention_purge_audit_log(), SECURITY DEFINER,
--   owned by librehr_owner and executable only by librehr_worker (granted
--   through librehr_grant_worker_privileges(), pattern of 0051). EXECUTE is
--   revoked from PUBLIC and librehr_app, so the API cannot call it.
-- * prevent_mod_audit_log now runs librehr_append_only_guard(), which still
--   refuses every UPDATE and every DELETE, except a DELETE made by the
--   table's owner while the transaction-local setting librehr.retention_purge
--   names this table. Only the purge function sets it. A runtime role that
--   sets the GUC itself still lacks the DELETE privilege; the owner could
--   already disable the trigger, so it gains nothing new.
-- * The function deletes only the current tenant's rows (app.current_org,
--   and audit_log keeps FORCE ROW LEVEL SECURITY), only rows older than the
--   cutoff, and refuses a cutoff inside the configured period. It always
--   keeps the newest entry of each p_keep_actions action (the chain
--   verifier's last heads and the last retention report).
-- * The caller writes a retention.run audit entry with the purged count
--   (counts only, no personal data) in the same transaction.
--
-- Additive (one column with a constant default, one new function, one
-- trigger re-pointed to a stricter-or-equal function); safe on a populated
-- database. Rollback: re-create prevent_mod_audit_log on
-- openhr_prevent_modification(), DROP FUNCTION
-- librehr_retention_purge_audit_log(timestamptz, text[]) and
-- librehr_append_only_guard(), and drop the column.

ALTER TABLE "retention_policies"
  ADD COLUMN IF NOT EXISTS "enforcement_enabled" boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN "retention_policies"."enforcement_enabled" IS
  'ADM-005: the organization allows the retention job to delete or anonymise this category (default off; the instance must also allow it).';

-- Append-only guard shared by the purgeable append-only tables.
CREATE OR REPLACE FUNCTION public.librehr_append_only_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('librehr.retention_purge', true) = TG_TABLE_NAME
     AND current_user = (
       SELECT pg_catalog.pg_get_userbyid(c.relowner)
       FROM pg_catalog.pg_class c
       WHERE c.oid = TG_RELID
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Table % is append-only. UPDATE and DELETE operations are strictly prohibited.', TG_TABLE_NAME;
END
$$;

DROP TRIGGER IF EXISTS "prevent_mod_audit_log" ON "audit_log";
CREATE TRIGGER "prevent_mod_audit_log"
  BEFORE UPDATE OR DELETE ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION public.librehr_append_only_guard();

CREATE OR REPLACE FUNCTION public.librehr_retention_purge_audit_log(
  p_cutoff timestamptz,
  p_keep_actions text[]
)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org', true), '')::uuid;
  v_days integer;
  v_deleted integer;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'retention purge needs a tenant context'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT rp.retention_days INTO v_days
  FROM public.retention_policies rp
  WHERE rp.organization_id = v_org
    AND rp.category = 'audit_log'
    AND rp.enforcement_enabled;
  IF v_days IS NULL THEN
    RAISE EXCEPTION 'audit_log retention enforcement is not enabled for this organization'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- The worker's cutoff is the start of a local day (runDate - days + 1),
  -- which is never later than now() minus days - 1 for a runDate up to today.
  IF p_cutoff IS NULL
     OR p_cutoff > now() - pg_catalog.make_interval(days => v_days - 1) THEN
    RAISE EXCEPTION 'cutoff is inside the configured audit_log retention period'
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_catalog.set_config('librehr.retention_purge', 'audit_log', true);
  DELETE FROM public.audit_log a
  WHERE a.organization_id = v_org
    AND a.created_at < p_cutoff
    AND a.id NOT IN (
      SELECT DISTINCT ON (k.action) k.id
      FROM public.audit_log k
      WHERE k.organization_id = v_org
        AND k.action = ANY (coalesce(p_keep_actions, '{}'::text[]))
      ORDER BY k.action, k.created_at DESC, k.id DESC
    );
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  PERFORM pg_catalog.set_config('librehr.retention_purge', '', true);
  RETURN v_deleted;
END
$$;

REVOKE ALL ON FUNCTION public.librehr_retention_purge_audit_log(timestamptz, text[]) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    REVOKE ALL ON FUNCTION public.librehr_retention_purge_audit_log(timestamptz, text[]) FROM librehr_app;
  END IF;
  -- Owned by the table owner, so the guard lets its DELETE through (pattern
  -- of 0035 when migrations run as another role).
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_owner')
     AND current_user <> 'librehr_owner'
     AND pg_catalog.pg_has_role(current_user, 'librehr_owner', 'MEMBER') THEN
    ALTER FUNCTION public.librehr_append_only_guard() OWNER TO librehr_owner;
    ALTER FUNCTION public.librehr_retention_purge_audit_log(timestamptz, text[]) OWNER TO librehr_owner;
  END IF;
END $$;

-- librehr_grant_worker_privileges() of 0051, plus EXECUTE on the purge.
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
  -- 0053: retention purge of audit_log (ADM-005).
  GRANT EXECUTE ON FUNCTION public.librehr_retention_purge_audit_log(timestamptz, text[]) TO librehr_worker;

  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    RAISE WARNING 'librehr_app does not exist; librehr_worker has only its worker-only grants';
  ELSIF NOT pg_catalog.pg_has_role('librehr_worker', 'librehr_app', 'USAGE') THEN
    RAISE WARNING 'librehr_worker does not inherit librehr_app; run infra/scripts/create-worker-role.sh as the bootstrap superuser';
  END IF;
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION public.librehr_grant_worker_privileges() FROM PUBLIC;

SELECT public.librehr_grant_worker_privileges();

COMMENT ON FUNCTION public.librehr_retention_purge_audit_log(timestamptz, text[]) IS
  'ADM-005 (0053): deletes the current tenant''s audit_log entries older than p_cutoff when the organization enabled audit_log enforcement, keeping the newest entry of each p_keep_actions action. Returns the number deleted. Worker only.';
