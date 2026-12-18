-- ADM-006: outbound webhook deliveries, written in the same transaction as
-- the event that caused them (one row per subscribed, enabled webhook). The
-- worker claims due rows, sends them outside any transaction, and records
-- the result. Finished rows are kept briefly as a delivery log, then purged.
CREATE TABLE webhook_delivery_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.current_org', true), '')::uuid REFERENCES organizations(id) ON DELETE CASCADE,
  -- Deleting a webhook drops its pending and logged deliveries.
  webhook_id uuid NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event text NOT NULL CHECK (event IN (
    'employee.created', 'employee.updated', 'employee.terminated',
    'leave.requested', 'leave.approved', 'leave.rejected',
    'time.clocked', 'document.uploaded')),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status_code integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK ((status = 'pending') = (completed_at IS NULL))
);
CREATE INDEX webhook_delivery_outbox_due_idx ON webhook_delivery_outbox (next_attempt_at, created_at, id)
  WHERE status = 'pending';
CREATE INDEX webhook_delivery_outbox_webhook_idx ON webhook_delivery_outbox (webhook_id);
CREATE INDEX webhook_delivery_outbox_completed_idx ON webhook_delivery_outbox (completed_at)
  WHERE status <> 'pending';
ALTER TABLE webhook_delivery_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_delivery_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY webhook_delivery_outbox_tenant ON webhook_delivery_outbox FOR ALL
  USING (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid);
-- Cross-organization access only inside the two functions below, which set
-- the flag for their own statement and reset it before returning.
CREATE POLICY webhook_delivery_outbox_dispatch ON webhook_delivery_outbox FOR SELECT TO CURRENT_USER
  USING (current_setting('librehr.webhook_dispatch', true) = 'on');
CREATE POLICY webhook_delivery_outbox_purge ON webhook_delivery_outbox FOR DELETE TO CURRENT_USER
  USING (current_setting('librehr.webhook_dispatch', true) = 'on');

-- Ids of due deliveries across organizations. It only lists them: the worker
-- claims each one inside its organization's RLS context (FOR UPDATE SKIP
-- LOCKED plus a lease on next_attempt_at) and commits before sending.
CREATE FUNCTION public.librehr_due_webhook_deliveries(p_limit integer)
RETURNS TABLE (delivery_id uuid, organization_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE previous text := current_setting('librehr.webhook_dispatch', true);
BEGIN
  PERFORM set_config('librehr.webhook_dispatch', 'on', true);
  RETURN QUERY SELECT d.id, d.organization_id FROM public.webhook_delivery_outbox d
    WHERE d.status = 'pending' AND d.next_attempt_at <= now()
    ORDER BY d.next_attempt_at, d.created_at, d.id
    LIMIT least(greatest(coalesce(p_limit, 0), 0), 500);
  PERFORM set_config('librehr.webhook_dispatch', coalesce(previous, ''), true);
END $$;
REVOKE ALL ON FUNCTION public.librehr_due_webhook_deliveries(integer) FROM PUBLIC;

-- Removes finished deliveries (delivered, failed or cancelled) completed
-- before the cutoff, in every organization. Pending rows are never touched.
CREATE FUNCTION public.librehr_purge_webhook_deliveries(p_completed_before timestamptz)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  previous text := current_setting('librehr.webhook_dispatch', true);
  removed integer;
BEGIN
  PERFORM set_config('librehr.webhook_dispatch', 'on', true);
  DELETE FROM public.webhook_delivery_outbox d
    WHERE d.status <> 'pending' AND d.completed_at < p_completed_before;
  GET DIAGNOSTICS removed = ROW_COUNT;
  PERFORM set_config('librehr.webhook_dispatch', coalesce(previous, ''), true);
  RETURN removed;
END $$;
REVOKE ALL ON FUNCTION public.librehr_purge_webhook_deliveries(timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_owner') THEN
    IF current_user <> 'librehr_owner' AND pg_has_role(current_user, 'librehr_owner', 'MEMBER') THEN
      ALTER TABLE public.webhook_delivery_outbox OWNER TO librehr_owner;
      ALTER FUNCTION public.librehr_due_webhook_deliveries(integer) OWNER TO librehr_owner;
      ALTER FUNCTION public.librehr_purge_webhook_deliveries(timestamptz) OWNER TO librehr_owner;
    END IF;
    ALTER POLICY webhook_delivery_outbox_dispatch ON webhook_delivery_outbox TO librehr_owner;
    ALTER POLICY webhook_delivery_outbox_purge ON webhook_delivery_outbox TO librehr_owner;
  END IF;
  -- The API only queues deliveries; it never reads, changes or removes them.
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_app') THEN
    REVOKE ALL ON webhook_delivery_outbox FROM librehr_app;
    GRANT INSERT ON webhook_delivery_outbox TO librehr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'openhr_app') THEN
    REVOKE ALL ON webhook_delivery_outbox FROM openhr_app;
    GRANT INSERT ON webhook_delivery_outbox TO openhr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_worker') THEN
    GRANT SELECT, UPDATE ON webhook_delivery_outbox TO librehr_worker;
    GRANT EXECUTE ON FUNCTION public.librehr_due_webhook_deliveries(integer) TO librehr_worker;
    GRANT EXECUTE ON FUNCTION public.librehr_purge_webhook_deliveries(timestamptz) TO librehr_worker;
  END IF;
END $$;

-- Keep the post-install worker-role bootstrap path in sync (0077, 0078).
CREATE OR REPLACE FUNCTION public.librehr_grant_worker_privileges()
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_worker') THEN RETURN false; END IF;
  GRANT UPDATE ON public.time_exports TO librehr_worker;
  GRANT INSERT, DELETE ON public.time_export_files TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_scheduler_organizations() TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_queued_time_exports(integer) TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_retention_purge_audit_log(timestamptz, text[]) TO librehr_worker;
  GRANT SELECT, UPDATE, DELETE ON public.notice_email_outbox TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_due_notice_emails(integer) TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_verify_audit_chain() TO librehr_worker;
  REVOKE ALL ON public.audit_chain_links FROM librehr_worker;
  GRANT SELECT, UPDATE ON public.webhook_delivery_outbox TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_due_webhook_deliveries(integer) TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_purge_webhook_deliveries(timestamptz) TO librehr_worker;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_app') THEN
    RAISE WARNING 'librehr_app does not exist; librehr_worker has only its worker-only grants';
  ELSIF NOT pg_has_role('librehr_worker', 'librehr_app', 'USAGE') THEN
    RAISE WARNING 'librehr_worker does not inherit librehr_app; run infra/scripts/create-worker-role.sh as the bootstrap superuser';
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.librehr_grant_worker_privileges() FROM PUBLIC;
SELECT public.librehr_grant_worker_privileges();
