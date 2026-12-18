-- 0080_audit_chain_deferred_link.sql
-- ADM-002 / ADM-005 follow-ups to 0078 (audit findings 22, 45, 47, 80).
--
-- 1. Shorter chain critical section. 0078 linked each audit entry in a
--    BEFORE INSERT trigger that took the organization's audit advisory lock,
--    and the lock lasted until commit. Everything a transaction did after its
--    first audit entry (a bulk month close runs a timesheet build per
--    employee) blocked every audited write of the organization, and a period
--    lock taken after the audit lock could deadlock with a reopen. Entries
--    are now linked by a DEFERRABLE INITIALLY DEFERRED constraint trigger
--    that runs at commit, after the transaction's own work: the lock is held
--    only for the linking and the commit itself.
--
--    Until commit a new entry carries chain_seq, prev_hash and hash NULL
--    (the columns lose NOT NULL). The commit-time trigger fills them through
--    one narrow exception in the append-only guard: the table owner (the
--    trigger is SECURITY DEFINER) may set the three chain columns of a row
--    that has none, changing nothing else, while the transaction-local flag
--    librehr.audit_link is on. Runtime roles still have no UPDATE privilege
--    (0018), and a committed row always carries its link, so the verifier's
--    unlinked_row check still covers anything left unlinked. The link format
--    and hash input are those of 0078: existing links are not rewritten.
--
-- 2. Verification without the write lock. librehr_verify_audit_chain() and
--    the purge trigger took the same advisory lock. Rows and links commit
--    together, so one statement's snapshot is already consistent: the lock
--    is dropped. librehr_verify_audit_chain_range() verifies one seq window,
--    so the daily worker job checks the chain in short batches, and
--    librehr_audit_chain_state() gives the head and a recorded link's hash so
--    the job can detect a rewound tail against its previous run.
--
-- 3. Retention floor. COMPLIANCE.md section 5 keeps export and inspector
--    access entries for at least four years (ET art. 34.9). The audit_log
--    purge never deletes time.* or inspector.* entries younger than 1461
--    days, whatever period the organization configured.
--
-- Safe on a populated database: existing rows keep their values; only
-- constraints are relaxed, functions replaced and one trigger added.
-- Rollback: recreate the 0078 functions and trigger, drop
-- audit_log_chain_link and the two new functions, restore 0053's guard and
-- purge, and SET NOT NULL again once no row is pending.

ALTER TABLE public.audit_log ALTER COLUMN chain_seq DROP NOT NULL;
ALTER TABLE public.audit_log ALTER COLUMN hash DROP NOT NULL;

-- Insert time: tenant check only. Callers can never preset chain values.
CREATE OR REPLACE FUNCTION public.librehr_audit_append() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.organization_id IS DISTINCT FROM NULLIF(current_setting('app.current_org', true), '')::uuid THEN
    RAISE EXCEPTION 'audit insert needs matching tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.chain_seq := NULL;
  NEW.prev_hash := NULL;
  NEW.hash := NULL;
  RETURN NEW;
END $$;

-- Commit time: link in insertion order. A multi-organization transaction
-- locks in the order it inserted (callers sort, see lockAuditOrganizations).
CREATE FUNCTION public.librehr_audit_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  last_link record;
  entry public.audit_log;
  previous_org text := current_setting('app.current_org', true);
BEGIN
  entry := NEW;
  PERFORM pg_advisory_xact_lock(hashtextextended('librehr-audit:' || NEW.organization_id::text, 0));
  -- The row's own tenant, whatever the transaction switched to since.
  PERFORM set_config('app.current_org', NEW.organization_id::text, true);
  SELECT l.seq, l.hash INTO last_link FROM public.audit_chain_links l
    WHERE l.organization_id = NEW.organization_id ORDER BY l.seq DESC LIMIT 1;
  entry.chain_seq := coalesce(last_link.seq, 0) + 1;
  entry.prev_hash := last_link.hash;
  entry.hash := public.librehr_audit_hash(entry);
  INSERT INTO public.audit_chain_links(organization_id, seq, audit_id, prev_hash, hash)
    VALUES (NEW.organization_id, entry.chain_seq, NEW.id, entry.prev_hash, entry.hash);
  PERFORM set_config('librehr.audit_link', 'on', true);
  UPDATE public.audit_log SET chain_seq = entry.chain_seq, prev_hash = entry.prev_hash, hash = entry.hash
    WHERE id = NEW.id AND organization_id = NEW.organization_id AND chain_seq IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'audit entry to link is missing'; END IF;
  PERFORM set_config('librehr.audit_link', '', true);
  PERFORM set_config('app.current_org', coalesce(previous_org, ''), true);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.librehr_audit_link() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER audit_log_chain_link AFTER INSERT ON public.audit_log
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.librehr_audit_link();

-- 0053's guard plus the single linking exception described above.
CREATE OR REPLACE FUNCTION public.librehr_append_only_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  is_owner boolean := current_user = (
    SELECT pg_catalog.pg_get_userbyid(c.relowner)
    FROM pg_catalog.pg_class c
    WHERE c.oid = TG_RELID
  );
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('librehr.retention_purge', true) = TG_TABLE_NAME
     AND is_owner THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'audit_log'
     AND current_setting('librehr.audit_link', true) = 'on'
     AND is_owner
     AND (pg_catalog.to_jsonb(OLD) ->> 'chain_seq') IS NULL
     AND (pg_catalog.to_jsonb(NEW) -> 'chain_seq') <> 'null'::jsonb
     AND (pg_catalog.to_jsonb(NEW) - ARRAY['chain_seq', 'prev_hash', 'hash'])
       = (pg_catalog.to_jsonb(OLD) - ARRAY['chain_seq', 'prev_hash', 'hash']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Table % is append-only. UPDATE and DELETE operations are strictly prohibited.', TG_TABLE_NAME;
END
$$;

-- Purge marks the link in the same transaction as the delete; row locks are
-- enough, and verification reads one snapshot.
CREATE OR REPLACE FUNCTION public.librehr_audit_purge_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public.audit_chain_links SET purged = true
    WHERE organization_id = OLD.organization_id AND seq = OLD.chain_seq AND audit_id = OLD.id AND NOT purged;
  IF NOT FOUND THEN RAISE EXCEPTION 'audit chain link missing during purge'; END IF;
  RETURN OLD;
END $$;

-- Links with seq in (p_after_seq, p_after_seq + p_limit], checked against the
-- link at p_after_seq. One row per problem; no rows means the window
-- verifies. Takes no lock.
CREATE FUNCTION public.librehr_verify_audit_chain_range(p_after_seq bigint, p_limit bigint)
RETURNS TABLE(seq bigint, problem text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE org uuid := NULLIF(current_setting('app.current_org', true), '')::uuid;
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'audit verification needs a tenant context' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_after_seq IS NULL OR p_after_seq < 0 OR p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'invalid verification window' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
    WITH win AS (
      SELECT l.*, lag(l.hash) OVER (ORDER BY l.seq) AS expected_prev
      FROM public.audit_chain_links l
      WHERE l.organization_id = org AND l.seq >= p_after_seq AND l.seq <= p_after_seq + p_limit
    ), ordered AS (
      SELECT w.*, p_after_seq + row_number() OVER (ORDER BY w.seq) AS expected_seq
      FROM win w WHERE w.seq > p_after_seq
    ), checked AS (
      SELECT l.seq, CASE
        WHEN l.seq <> l.expected_seq OR l.prev_hash IS DISTINCT FROM l.expected_prev THEN 'broken_link'
        WHEN l.purged AND a.id IS NOT NULL THEN 'purged_row_present'
        WHEN NOT l.purged AND a.id IS NULL THEN 'missing_row'
        WHEN a.id IS NOT NULL AND (a.chain_seq IS DISTINCT FROM l.seq OR a.prev_hash IS DISTINCT FROM l.prev_hash
          OR a.hash IS DISTINCT FROM l.hash OR public.librehr_audit_hash(a) IS DISTINCT FROM l.hash) THEN 'row_mismatch'
        END AS problem
      FROM ordered l LEFT JOIN public.audit_log a ON a.organization_id = org AND a.id = l.audit_id
    )
    SELECT c.seq, c.problem FROM checked c WHERE c.problem IS NOT NULL ORDER BY c.seq;
END $$;
REVOKE ALL ON FUNCTION public.librehr_verify_audit_chain_range(bigint, bigint) FROM PUBLIC;

-- Newest link, the hash of the link at p_seq (when given) and the number of
-- committed entries without a link, read on one snapshot.
CREATE FUNCTION public.librehr_audit_chain_state(p_seq bigint DEFAULT NULL)
RETURNS TABLE(head_seq bigint, head_hash text, hash_at_seq text, unlinked bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE org uuid := NULLIF(current_setting('app.current_org', true), '')::uuid;
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'audit verification needs a tenant context' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY SELECT
    (SELECT l.seq FROM public.audit_chain_links l WHERE l.organization_id = org ORDER BY l.seq DESC LIMIT 1),
    (SELECT l.hash FROM public.audit_chain_links l WHERE l.organization_id = org ORDER BY l.seq DESC LIMIT 1),
    (SELECT l.hash FROM public.audit_chain_links l WHERE l.organization_id = org AND l.seq = p_seq),
    (SELECT count(*) FROM public.audit_log a WHERE a.organization_id = org AND NOT EXISTS
      (SELECT 1 FROM public.audit_chain_links l WHERE l.organization_id = org AND l.audit_id = a.id));
END $$;
REVOKE ALL ON FUNCTION public.librehr_audit_chain_state(bigint) FROM PUBLIC;

-- Same result as 0078's verifier, without the advisory lock: one statement,
-- one snapshot.
CREATE OR REPLACE FUNCTION public.librehr_verify_audit_chain() RETURNS TABLE(seq bigint, problem text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE org uuid := NULLIF(current_setting('app.current_org', true), '')::uuid;
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'audit verification needs a tenant context' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY
    SELECT r.seq, r.problem FROM public.librehr_verify_audit_chain_range(0,
      coalesce((SELECT max(l.seq) FROM public.audit_chain_links l WHERE l.organization_id = org), 0) + 1) r
    UNION ALL
    SELECT a.chain_seq, 'unlinked_row' FROM public.audit_log a
    WHERE a.organization_id = org AND NOT EXISTS
      (SELECT 1 FROM public.audit_chain_links l WHERE l.organization_id = org AND l.audit_id = a.id);
END $$;

-- ADM-005: the four-year floor for time and inspector entries (COMPLIANCE.md
-- section 5). Otherwise 0053's function unchanged.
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

  IF p_cutoff IS NULL
     OR p_cutoff > now() - pg_catalog.make_interval(days => v_days - 1) THEN
    RAISE EXCEPTION 'cutoff is inside the configured audit_log retention period'
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_catalog.set_config('librehr.retention_purge', 'audit_log', true);
  DELETE FROM public.audit_log a
  WHERE a.organization_id = v_org
    AND a.created_at < p_cutoff
    AND NOT ((a.action LIKE 'time.%' OR a.action LIKE 'inspector.%')
             AND a.created_at >= now() - pg_catalog.make_interval(days => 1461))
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

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'librehr_app') THEN
    GRANT EXECUTE ON FUNCTION public.librehr_verify_audit_chain_range(bigint, bigint) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_audit_chain_state(bigint) TO librehr_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openhr_app') THEN
    GRANT EXECUTE ON FUNCTION public.librehr_verify_audit_chain_range(bigint, bigint) TO openhr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_audit_chain_state(bigint) TO openhr_app;
  END IF;
END $$;

-- SECURITY DEFINER functions run as the table owner, so FORCE RLS and the
-- guard's owner check apply to them (pattern of 0078).
DO $$
DECLARE owner_name name;
BEGIN
  SELECT pg_get_userbyid(relowner) INTO owner_name FROM pg_class WHERE oid = 'public.audit_log'::regclass;
  IF owner_name <> current_user THEN
    EXECUTE format('ALTER FUNCTION public.librehr_audit_link() OWNER TO %I', owner_name);
    EXECUTE format('ALTER FUNCTION public.librehr_verify_audit_chain_range(bigint, bigint) OWNER TO %I', owner_name);
    EXECUTE format('ALTER FUNCTION public.librehr_audit_chain_state(bigint) OWNER TO %I', owner_name);
  END IF;
END $$;

-- Keep the post-install worker-role bootstrap path in sync (0077-0079).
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
  GRANT EXECUTE ON FUNCTION public.librehr_verify_audit_chain_range(bigint, bigint) TO librehr_worker;
  GRANT EXECUTE ON FUNCTION public.librehr_audit_chain_state(bigint) TO librehr_worker;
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
