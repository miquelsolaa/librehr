-- ADM-002: chain all audit writers, including direct SQL and security-definer
-- writers. Backfill is a baseline of the data present at upgrade, not proof of
-- its prior integrity. Hash-only tombstones preserve links after retention.
LOCK TABLE public.audit_log IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE public.audit_log ADD COLUMN chain_seq bigint;
CREATE TABLE public.audit_chain_links (
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  audit_id uuid NOT NULL,
  prev_hash text,
  hash text NOT NULL,
  purged boolean NOT NULL DEFAULT false,
  PRIMARY KEY (organization_id, seq),
  UNIQUE (organization_id, audit_id)
);
ALTER TABLE public.audit_chain_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_chain_links FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_chain_links_tenant ON public.audit_chain_links
  USING (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid);
REVOKE ALL ON public.audit_chain_links FROM PUBLIC;

-- Explicit UTC formatting and jsonb's canonical key ordering make the input
-- independent of the session timezone and JSON insertion order.
CREATE FUNCTION public.librehr_audit_hash(a public.audit_log) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, public SET timezone = 'UTC' AS $$
  SELECT encode(public.digest(convert_to(jsonb_build_array(
    'librehr-audit-v1', a.organization_id, a.chain_seq, a.prev_hash, a.id,
    a.actor_id, a.action, a.entity_type, a.entity_id, a.resource_type,
    a.resource_id, a.details, a.metadata, a.ip_address, a.user_agent,
    to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  )::text, 'UTF8'), 'sha256'), 'hex')
$$;

-- The advisory lock is transaction-scoped, so concurrent inserts, purges and
-- verification observe one order per tenant and rollbacks leave no gap.
CREATE FUNCTION public.librehr_audit_append() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE last_link record;
BEGIN
  IF NEW.organization_id IS DISTINCT FROM NULLIF(current_setting('app.current_org', true), '')::uuid THEN
    RAISE EXCEPTION 'audit insert needs matching tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('librehr-audit:' || NEW.organization_id::text, 0));
  SELECT seq, hash INTO last_link FROM public.audit_chain_links
    WHERE organization_id = NEW.organization_id ORDER BY seq DESC LIMIT 1;
  NEW.chain_seq := coalesce(last_link.seq, 0) + 1;
  NEW.prev_hash := last_link.hash;
  NEW.hash := public.librehr_audit_hash(NEW);
  INSERT INTO public.audit_chain_links(organization_id, seq, audit_id, prev_hash, hash)
    VALUES (NEW.organization_id, NEW.chain_seq, NEW.id, NEW.prev_hash, NEW.hash);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.librehr_audit_append() FROM PUBLIC;

-- Existing rows are linked deterministically while ordinary writes are blocked.
ALTER TABLE public.audit_log DISABLE TRIGGER prevent_mod_audit_log;
DO $$
DECLARE org record; entry public.audit_log; previous text := current_setting('app.current_org', true);
  seq bigint; prior text; calculated text;
BEGIN
  FOR org IN SELECT id FROM public.organizations ORDER BY id LOOP
    PERFORM set_config('app.current_org', org.id::text, true);
    seq := 0; prior := NULL;
    FOR entry IN SELECT * FROM public.audit_log WHERE organization_id = org.id ORDER BY created_at, id LOOP
      seq := seq + 1;
      entry.chain_seq := seq; entry.prev_hash := prior;
      calculated := public.librehr_audit_hash(entry);
      UPDATE public.audit_log SET chain_seq = seq, prev_hash = prior, hash = calculated WHERE id = entry.id;
      INSERT INTO public.audit_chain_links VALUES (org.id, seq, entry.id, prior, calculated, false);
      prior := calculated;
    END LOOP;
  END LOOP;
  PERFORM set_config('app.current_org', coalesce(previous, ''), true);
END $$;
ALTER TABLE public.audit_log ENABLE TRIGGER prevent_mod_audit_log;
ALTER TABLE public.audit_log ALTER COLUMN chain_seq SET NOT NULL;
ALTER TABLE public.audit_log ALTER COLUMN hash SET NOT NULL;
CREATE UNIQUE INDEX audit_log_org_chain_seq_idx ON public.audit_log(organization_id, chain_seq);
CREATE TRIGGER audit_log_chain_append BEFORE INSERT ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.librehr_audit_append();

-- The existing retention guard authorizes the deletion; only its owner can
-- reach this trigger. Keep just the link and flag, never the removed payload.
CREATE FUNCTION public.librehr_audit_purge_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('librehr-audit:' || OLD.organization_id::text, 0));
  UPDATE public.audit_chain_links SET purged = true
    WHERE organization_id = OLD.organization_id AND seq = OLD.chain_seq AND audit_id = OLD.id AND NOT purged;
  IF NOT FOUND THEN RAISE EXCEPTION 'audit chain link missing during purge'; END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.librehr_audit_purge_link() FROM PUBLIC;
CREATE TRIGGER audit_log_chain_purge AFTER DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.librehr_audit_purge_link();

-- One row per broken link; no rows means the visible tenant chain verifies.
CREATE FUNCTION public.librehr_verify_audit_chain() RETURNS TABLE(seq bigint, problem text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE org uuid := NULLIF(current_setting('app.current_org', true), '')::uuid;
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'audit verification needs a tenant context' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('librehr-audit:' || org::text, 0));
  RETURN QUERY
    WITH ordered AS (
      SELECT l.*, lag(l.hash) OVER (ORDER BY l.seq) AS expected_prev,
        row_number() OVER (ORDER BY l.seq) AS expected_seq
      FROM public.audit_chain_links l WHERE l.organization_id = org
    )
    SELECT l.seq, CASE
      WHEN l.seq <> l.expected_seq OR l.prev_hash IS DISTINCT FROM l.expected_prev THEN 'broken_link'
      WHEN l.purged AND a.id IS NOT NULL THEN 'purged_row_present'
      WHEN NOT l.purged AND a.id IS NULL THEN 'missing_row'
      WHEN a.id IS NOT NULL AND (a.chain_seq <> l.seq OR a.prev_hash IS DISTINCT FROM l.prev_hash
        OR a.hash IS DISTINCT FROM l.hash OR public.librehr_audit_hash(a) IS DISTINCT FROM l.hash) THEN 'row_mismatch'
      END
    FROM ordered l LEFT JOIN public.audit_log a ON a.organization_id = org AND a.id = l.audit_id
    WHERE l.seq <> l.expected_seq OR l.prev_hash IS DISTINCT FROM l.expected_prev
      OR (l.purged AND a.id IS NOT NULL) OR (NOT l.purged AND a.id IS NULL)
      OR (a.id IS NOT NULL AND (a.chain_seq <> l.seq OR a.prev_hash IS DISTINCT FROM l.prev_hash
        OR a.hash IS DISTINCT FROM l.hash OR public.librehr_audit_hash(a) IS DISTINCT FROM l.hash))
    UNION ALL
    SELECT a.chain_seq, 'unlinked_row' FROM public.audit_log a
    WHERE a.organization_id = org AND NOT EXISTS
      (SELECT 1 FROM public.audit_chain_links l WHERE l.organization_id = org AND l.audit_id = a.id);
END $$;
REVOKE ALL ON FUNCTION public.librehr_verify_audit_chain() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'librehr_app') THEN
    REVOKE ALL ON public.audit_chain_links FROM librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_verify_audit_chain() TO librehr_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'librehr_worker') THEN
    REVOKE ALL ON public.audit_chain_links FROM librehr_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openhr_app') THEN
    REVOKE ALL ON public.audit_chain_links FROM openhr_app;
  END IF;
END $$;

-- Keep SECURITY DEFINER ownership aligned with the protected table even when
-- an administrator runs migrations. This also keeps FORCE RLS effective.
DO $$
DECLARE owner_name name;
BEGIN
  SELECT pg_get_userbyid(relowner) INTO owner_name FROM pg_class WHERE oid = 'public.audit_log'::regclass;
  IF owner_name <> current_user THEN
    EXECUTE format('ALTER TABLE public.audit_chain_links OWNER TO %I', owner_name);
    EXECUTE format('ALTER FUNCTION public.librehr_audit_hash(public.audit_log) OWNER TO %I', owner_name);
    EXECUTE format('ALTER FUNCTION public.librehr_audit_append() OWNER TO %I', owner_name);
    EXECUTE format('ALTER FUNCTION public.librehr_audit_purge_link() OWNER TO %I', owner_name);
    EXECUTE format('ALTER FUNCTION public.librehr_verify_audit_chain() OWNER TO %I', owner_name);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openhr_app') THEN
    GRANT EXECUTE ON FUNCTION public.librehr_verify_audit_chain() TO openhr_app;
  END IF;
END $$;

-- The bootstrap script calls this function after creating a worker, including
-- when the worker did not exist during migration. Preserve all 0053 grants.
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
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_app') THEN
    RAISE WARNING 'librehr_app does not exist; librehr_worker has only its worker-only grants';
  ELSIF NOT pg_has_role('librehr_worker', 'librehr_app', 'USAGE') THEN
    RAISE WARNING 'librehr_worker does not inherit librehr_app; run infra/scripts/create-worker-role.sh as the bootstrap superuser';
  END IF;
  RETURN true;
END $$;
SELECT public.librehr_grant_worker_privileges();
