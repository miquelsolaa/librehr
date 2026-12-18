-- 0086_audit_link_lock_order.sql
-- ADM-002 follow-ups to 0080 (review of the audit-log chain work).
--
-- 1. Lock order at commit. 0080 links a transaction's audit entries at
--    commit, one row at a time in insertion order, and each link takes its
--    organization's audit advisory lock. Two transactions that wrote entries
--    for the same two organizations in opposite orders (operator 2FA reset,
--    account recovery, token revocation across organizations) could each
--    hold one lock and wait for the other: a deadlock at commit, unless the
--    caller had called lockAuditOrganizations first. The insert trigger now
--    records every organization a transaction writes an entry for, in the
--    transaction-local setting librehr.audit_orgs, and the first link at
--    commit takes all of those locks sorted by organization id (the order
--    lockAuditOrganizations uses) before it links anything. Advisory locks
--    are reentrant, so a caller that locked first is unaffected. If entries
--    are linked early (SET CONSTRAINTS ... IMMEDIATE) and more are written
--    afterwards, the next link takes the locks again for the new set.
--
-- 2. Vacuum. Since 0080 every audit_log row is written by its INSERT and
--    then updated once by the commit-time link, which leaves one dead tuple
--    (and dead index entries, as chain_seq is indexed) per entry. The
--    default autovacuum scale factor (20% of the table) lets a large
--    audit_log accumulate that much bloat between runs; the table is
--    vacuumed at 2% instead. See docs/self-hosting.md.
--
-- Safe on a populated database: functions are replaced and a storage
-- parameter set; no row changes. Rollback: recreate librehr_audit_append()
-- and librehr_audit_link() from 0080 and
-- ALTER TABLE public.audit_log RESET (autovacuum_vacuum_scale_factor,
-- autovacuum_vacuum_threshold).

-- Insert time: tenant check, and remember the organization for the link.
CREATE OR REPLACE FUNCTION public.librehr_audit_append() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  orgs text := coalesce(current_setting('librehr.audit_orgs', true), '');
BEGIN
  IF NEW.organization_id IS DISTINCT FROM NULLIF(current_setting('app.current_org', true), '')::uuid THEN
    RAISE EXCEPTION 'audit insert needs matching tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (NEW.organization_id::text = ANY (string_to_array(orgs, ','))) THEN
    PERFORM set_config('librehr.audit_orgs',
      CASE WHEN orgs = '' THEN '' ELSE orgs || ',' END || NEW.organization_id::text, true);
  END IF;
  NEW.chain_seq := NULL;
  NEW.prev_hash := NULL;
  NEW.hash := NULL;
  RETURN NEW;
END $$;

-- Commit time: lock every organization the transaction wrote for, sorted,
-- then link in insertion order as 0080 does.
CREATE OR REPLACE FUNCTION public.librehr_audit_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  last_link record;
  entry public.audit_log;
  previous_org text := current_setting('app.current_org', true);
  orgs text := coalesce(current_setting('librehr.audit_orgs', true), '');
  org uuid;
BEGIN
  entry := NEW;
  IF orgs <> coalesce(current_setting('librehr.audit_orgs_locked', true), '') THEN
    FOR org IN
      SELECT DISTINCT o::uuid FROM unnest(string_to_array(orgs, ',')) AS o ORDER BY 1
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('librehr-audit:' || org::text, 0));
    END LOOP;
    PERFORM set_config('librehr.audit_orgs_locked', orgs, true);
  END IF;
  -- Already held unless the setting was tampered with; reentrant.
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

ALTER TABLE public.audit_log SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 1000
);

-- SECURITY DEFINER functions run as the table owner (pattern of 0078, 0080).
DO $$
DECLARE owner_name name;
BEGIN
  SELECT pg_get_userbyid(relowner) INTO owner_name FROM pg_class WHERE oid = 'public.audit_log'::regclass;
  IF owner_name <> current_user THEN
    EXECUTE format('ALTER FUNCTION public.librehr_audit_append() OWNER TO %I', owner_name);
    EXECUTE format('ALTER FUNCTION public.librehr_audit_link() OWNER TO %I', owner_name);
  END IF;
END $$;
