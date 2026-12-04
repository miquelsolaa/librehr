-- 0053_break_glass_guard_lock.sql
-- AUTH-004 (issue #219): serialize the break-glass guard.
--
-- The guard refuses to remove the last break-glass admin (an active admin
-- with TOTP) of an organization that requires SSO. Two requests that each
-- remove a different break-glass admin (two admins switching off 2FA at the
-- same moment) could both read "another one is left" and both succeed. The
-- guard now locks the organization row (FOR NO KEY UPDATE) before it reads
-- the admin set; the API runs the check and the change in one transaction,
-- so a second request waits for the first to commit and then re-reads.
-- SsoRepository takes the same row lock for the tenant-scoped paths
-- (termination, demotion through an invitation, enabling enforcement), so
-- every path that can remove a break-glass admin is serialized per
-- organization.
--
-- FOR NO KEY UPDATE, not FOR UPDATE: it conflicts with itself and with
-- updates of the row, but not with the FOR KEY SHARE locks that foreign-key
-- checks take, so inserts into tenant tables are never blocked by the guard.
--
-- librehr_auth_last_break_glass(text) keeps its signature, owner and grants
-- (CREATE OR REPLACE). Called outside a transaction (API processes of the
-- previous release), the lock is released at once and the function answers
-- exactly as before, so rolling deploys are safe.
--
-- Safe on a populated database: no table or row changes.
--
-- Rollback: re-run section 5 of 0041_sso_enforcement.sql (the function
-- without the lock).

CREATE OR REPLACE FUNCTION librehr_auth_last_break_glass(p_token text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  previous text := current_setting('librehr.identity_lookup', true);
  v_user uuid;
  v_last boolean;
BEGIN
  SELECT s.user_id INTO v_user
  FROM public.sessions s
  WHERE s.token = p_token AND s.expires_at > now();
  IF v_user IS NULL THEN
    RETURN false;
  END IF;

  PERFORM set_config('librehr.identity_lookup', 'on', true);
  -- Every organization the user belongs to, in id order so two guards never
  -- wait on each other in opposite orders. organizations is a global table
  -- without RLS; memberships is read through the owner lookup policy.
  PERFORM 1
  FROM public.organizations org
  WHERE org.id IN (
    SELECT m.organization_id FROM public.memberships m WHERE m.user_id = v_user
  )
  ORDER BY org.id
  FOR NO KEY UPDATE;

  -- A volatile function takes a new snapshot per statement, so under READ
  -- COMMITTED this sees what a competing guard committed before the lock
  -- was granted.
  SELECT EXISTS (
    SELECT 1
    FROM public.memberships m
    JOIN public.users u ON u.id = m.user_id
    JOIN public.sso_configurations c
      ON c.organization_id = m.organization_id AND c.enabled AND c.enforce_sso
    WHERE m.user_id = v_user
      AND u.two_factor_enabled
      AND EXISTS (
        SELECT 1 FROM public.librehr_auth_membership(v_user, m.organization_id) a
        WHERE a.role = 'admin'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.memberships o
        JOIN public.users ou ON ou.id = o.user_id
        WHERE o.organization_id = m.organization_id
          AND o.user_id <> v_user
          AND o.role = 'admin'
          AND ou.two_factor_enabled
          AND EXISTS (
            SELECT 1
            FROM public.librehr_auth_membership(o.user_id, o.organization_id) b
            WHERE b.role = 'admin'
          )
      )
  ) INTO v_last;
  PERFORM set_config('librehr.identity_lookup', coalesce(previous, ''), true);
  RETURN v_last;
END
$$;
