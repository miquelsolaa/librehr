-- 0084_two_factor_reset_hardening.sql
-- AUTH-001 / AUTH-003: review follow-ups to 0081.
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
