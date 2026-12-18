-- 0084_two_factor_reset_hardening.sql
-- AUTH-001 / AUTH-003 / AUTH-004: review follow-ups to 0081.
--
-- 1. Open email verification links. 0081 lower-cased users.email, but an
--    open link keeps the address it was issued for, and
--    librehr_auth_email_verification_link only matches while that equals
--    users.email: a link issued to Ana@example.com stopped working. Open
--    links get the same lower-case address. Spent and expired links are
--    left as they were (they never match again anyway).
-- 2. librehr_auth_member_elsewhere(user): any membership in another
--    organization now counts, including expired access and a terminated
--    employee. Such an account can be invited back, or its access extended,
--    at any time, and its second factor then protects that organization
--    again: an administrator of one organization must not remove it. NULL
--    when the user is not a member of the current organization, as before.
-- 3. librehr_auth_reset_two_factor(email, lift_sso) replaces the one
--    argument version. Before it changes anything it locks the account's
--    organizations, like the break-glass guard (0053), and finds those that
--    require SSO and where this account is the only break-glass admin (an
--    active admin with 2FA). Without p_lift_sso it changes nothing and
--    returns those organizations with sso_blocked = true: resetting the
--    factor would leave nobody able to sign in with a password if the
--    identity provider fails. With p_lift_sso it first turns "Require SSO"
--    off in exactly those organizations (sso_lifted_config names each
--    configuration, for the caller's audit entries), then resets as before.
-- 4. Operator functions are no longer callable by the runtime role. The
--    reset-two-factor and recover-account commands connect as the schema
--    owner (DATABASE_MIGRATION_URL), like crypto-rewrap: a compromised API
--    process cannot reset any account's password or second factor through
--    them. librehr_auth_reset_two_factor is owner-only from the start, and
--    librehr_auth_recover_account (0058) loses its librehr_app grant.
--
-- Safe on a populated database and idempotent.

-- 1. Open email verification links follow the stored address case.
UPDATE public.email_verification_tokens
SET email = lower(btrim(email))
WHERE used_at IS NULL
  AND expires_at > now()
  AND email <> lower(btrim(email));

-- 2. Any membership elsewhere counts.
CREATE OR REPLACE FUNCTION public.librehr_auth_member_elsewhere(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  previous_lookup text := current_setting('librehr.identity_lookup', true);
  v_org uuid := NULLIF(current_setting('app.current_org', true), '')::uuid;
  v_member boolean;
  v_elsewhere boolean;
BEGIN
  IF p_user_id IS NULL OR v_org IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('librehr.identity_lookup', 'on', true);
  SELECT
    bool_or(m.organization_id = v_org),
    bool_or(m.organization_id <> v_org)
  INTO v_member, v_elsewhere
  FROM public.memberships m
  WHERE m.user_id = p_user_id;
  PERFORM set_config('librehr.identity_lookup', coalesce(previous_lookup, ''), true);
  IF v_member IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  RETURN coalesce(v_elsewhere, false);
END
$$;

-- 3. The operator reset, guarded for the SSO break-glass admin.
DROP FUNCTION IF EXISTS public.librehr_auth_reset_two_factor(text);

CREATE OR REPLACE FUNCTION public.librehr_auth_reset_two_factor(
  p_email text,
  p_lift_sso boolean
)
RETURNS TABLE (
  user_id uuid,
  organization_id uuid,
  sso_blocked boolean,
  sso_lifted_config uuid
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  previous_lookup text := current_setting('librehr.identity_lookup', true);
  previous_org text := current_setting('app.current_org', true);
  v_user uuid;
  v_orgs uuid[];
  v_configs uuid[];
  i integer;
BEGIN
  SELECT u.id INTO v_user
  FROM public.users u
  WHERE u.email = lower(btrim(p_email))
  FOR UPDATE;
  IF v_user IS NULL THEN
    RETURN;
  END IF;

  PERFORM set_config('librehr.identity_lookup', 'on', true);
  -- Same lock and order as librehr_auth_last_break_glass (0053), so this
  -- check and every other path that removes a break-glass admin serialize.
  PERFORM 1
  FROM public.organizations org
  WHERE org.id IN (
    SELECT m.organization_id FROM public.memberships m WHERE m.user_id = v_user
  )
  ORDER BY org.id
  FOR NO KEY UPDATE;

  SELECT coalesce(array_agg(m.organization_id ORDER BY m.organization_id), '{}'),
         coalesce(array_agg(c.id ORDER BY m.organization_id), '{}')
  INTO v_orgs, v_configs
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
    );

  IF cardinality(v_orgs) > 0 AND p_lift_sso IS NOT TRUE THEN
    PERFORM set_config('librehr.identity_lookup', coalesce(previous_lookup, ''), true);
    RETURN QUERY
      SELECT v_user, blocked.id, true, NULL::uuid
      FROM unnest(v_orgs) AS blocked(id);
    RETURN;
  END IF;

  -- sso_configurations has forced RLS: write each one in its tenant.
  FOR i IN 1 .. cardinality(v_orgs) LOOP
    PERFORM set_config('app.current_org', v_orgs[i]::text, true);
    UPDATE public.sso_configurations
    SET enforce_sso = false, updated_at = now()
    WHERE id = v_configs[i];
  END LOOP;
  PERFORM set_config('app.current_org', coalesce(previous_org, ''), true);

  UPDATE public.users
  SET two_factor_enabled = false,
      two_factor_secret = NULL,
      two_factor_recovery_codes = NULL,
      two_factor_pending_secret = NULL,
      two_factor_pending_recovery_codes = NULL,
      two_factor_pending_expires_at = NULL,
      two_factor_last_step = NULL,
      updated_at = now()
  WHERE id = v_user;
  DELETE FROM public.sessions WHERE user_id = v_user;

  RETURN QUERY
    SELECT v_user, m.organization_id, false,
           v_configs[array_position(v_orgs, m.organization_id)]
    FROM public.memberships m
    WHERE m.user_id = v_user
    UNION ALL
    SELECT v_user, NULL::uuid, false, NULL::uuid
    WHERE NOT EXISTS (SELECT 1 FROM public.memberships m2 WHERE m2.user_id = v_user);
  PERFORM set_config('librehr.identity_lookup', coalesce(previous_lookup, ''), true);
END
$$;

-- 4. Owner only: no grant to librehr_app (librehr_worker inherits from it).
REVOKE ALL ON FUNCTION public.librehr_auth_reset_two_factor(text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_recover_account(text, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    REVOKE ALL ON FUNCTION public.librehr_auth_recover_account(text, text) FROM librehr_app;
  END IF;
END $$;
