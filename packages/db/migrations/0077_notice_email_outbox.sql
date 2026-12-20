-- NOT-001: commit notice mail atomically with the event that caused it.
CREATE TABLE notice_email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.current_org', true), '')::uuid REFERENCES organizations(id) ON DELETE CASCADE,
  recipient text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX notice_email_outbox_due_idx ON notice_email_outbox (next_attempt_at, created_at, id);
ALTER TABLE notice_email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE notice_email_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY notice_email_outbox_tenant ON notice_email_outbox FOR ALL
  USING (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid);
CREATE POLICY notice_email_outbox_dispatch ON notice_email_outbox FOR SELECT TO CURRENT_USER
  USING (current_setting('librehr.notice_dispatch', true) = 'on');
CREATE FUNCTION public.librehr_due_notice_emails(p_limit integer)
RETURNS TABLE (notice_id uuid, organization_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE previous text := current_setting('librehr.notice_dispatch', true);
BEGIN
  PERFORM set_config('librehr.notice_dispatch', 'on', true);
  RETURN QUERY SELECT n.id, n.organization_id FROM public.notice_email_outbox n
    WHERE n.next_attempt_at <= now() ORDER BY n.next_attempt_at, n.created_at, n.id
    LIMIT least(greatest(coalesce(p_limit, 0), 0), 500);
  PERFORM set_config('librehr.notice_dispatch', coalesce(previous, ''), true);
END $$;
REVOKE ALL ON FUNCTION public.librehr_due_notice_emails(integer) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_owner') THEN
    IF current_user <> 'librehr_owner' AND pg_has_role(current_user, 'librehr_owner', 'MEMBER') THEN
      ALTER TABLE public.notice_email_outbox OWNER TO librehr_owner;
      ALTER FUNCTION public.librehr_due_notice_emails(integer) OWNER TO librehr_owner;
    END IF;
    ALTER POLICY notice_email_outbox_dispatch ON notice_email_outbox TO librehr_owner;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_app') THEN
    REVOKE ALL ON notice_email_outbox FROM librehr_app;
    GRANT INSERT ON notice_email_outbox TO librehr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'openhr_app') THEN
    REVOKE ALL ON notice_email_outbox FROM openhr_app;
    GRANT INSERT ON notice_email_outbox TO openhr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_worker') THEN
    GRANT SELECT, UPDATE, DELETE ON notice_email_outbox TO librehr_worker;
    GRANT EXECUTE ON FUNCTION public.librehr_due_notice_emails(integer) TO librehr_worker;
  END IF;
END $$;

-- Keep the post-install worker-role bootstrap path in sync with this migration.
CREATE OR REPLACE FUNCTION public.librehr_grant_worker_privileges()
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_worker') THEN RETURN false; END IF;
  GRANT UPDATE ON public.time_exports TO librehr_worker;
  GRANT INSERT, DELETE ON public.time_export_files TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_scheduler_organizations() TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_queued_time_exports(integer) TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_retention_purge_audit_log(timestamptz, text[]) TO librehr_worker;
  GRANT SELECT, UPDATE, DELETE ON public.notice_email_outbox TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_due_notice_emails(integer) TO librehr_worker;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    RAISE WARNING 'librehr_app does not exist; librehr_worker has only its worker-only grants';
  ELSIF NOT pg_catalog.pg_has_role('librehr_worker', 'librehr_app', 'USAGE') THEN
    RAISE WARNING 'librehr_worker does not inherit librehr_app; run infra/scripts/create-worker-role.sh as the bootstrap superuser';
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.librehr_grant_worker_privileges() FROM PUBLIC;
SELECT public.librehr_grant_worker_privileges();
