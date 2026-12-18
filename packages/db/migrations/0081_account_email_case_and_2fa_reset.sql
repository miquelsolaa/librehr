-- 0081_account_email_case_and_2fa_reset.sql
-- AUTH-001 / AUTH-003: account emails are stored in lower case, and a lost
-- second factor can be reset by an administrator or the operator.
--
-- 1. Email case. Sign-in, password reset and setup matched users.email
--    exactly, while invitations stored addresses in lower case: someone
--    invited as ana@example.com who typed Ana@example.com got "invalid
--    credentials", and setup could create Admin@example.com next to a later
--    admin@example.com. The API now trims and lower-cases every address it
--    receives; the users_normalize_email trigger lower-cases every write
--    and users_email_lower_check states the invariant, so users_email_key
--    (exact) also keeps addresses unique without regard to case.
--
--    Existing addresses are lower-cased first. Two accounts that differ only
--    by case cannot both be kept under the constraint and merging them is a
--    human decision, so the migration then stops with an error that gives
--    their number (never an address) and changes nothing. No release has
--    shipped that could create such pairs; a development database that has
--    them is reset or fixed by hand.
-- 2. librehr_auth_member_elsewhere(user): whether a member of the current
--    organization also holds an active membership in another one. An
--    administrator may reset the second factor only of a member who belongs
--    to their organization alone (the account's 2FA protects every
--    organization it can open). NULL when the user is not a member of the
--    current organization, so the function cannot probe other accounts.
-- 3. librehr_auth_reset_two_factor(email): the operator's reset-two-factor
--    command. Clears the account's TOTP secret, recovery codes, pending setup
--    and last step, ends every session, and returns the user id and each
--    organization it belongs to (for the caller's audit entries). Token
--    revocation stays with the caller (librehr_revoke_user_tokens, 0039), as
--    for librehr_auth_recover_account (0058).
--
-- users is global (no RLS). Writes to it are blocked until commit (SHARE ROW
-- EXCLUSIVE; reads continue), so no address can change between the check and
-- the constraint.

LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  v_accounts integer;
BEGIN
  SELECT count(*)::int INTO v_accounts
  FROM public.users u
  WHERE EXISTS (
    SELECT 1 FROM public.users o
    WHERE o.id <> u.id AND lower(btrim(o.email)) = lower(btrim(u.email))
  );
  IF v_accounts > 0 THEN
    RAISE EXCEPTION '0081: % accounts share an email address that differs only by case; give each a distinct address, then migrate again', v_accounts;
  END IF;
END $$;

UPDATE public.users
SET email = lower(btrim(email)), updated_at = now()
WHERE email <> lower(btrim(email));

-- Every write is normalised too, whichever code path makes it; the CHECK
-- states the invariant.
CREATE OR REPLACE FUNCTION public.librehr_users_normalize_email()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.email := lower(btrim(NEW.email));
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS users_normalize_email ON public.users;
CREATE TRIGGER users_normalize_email
  BEFORE INSERT OR UPDATE OF email ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.librehr_users_normalize_email();

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_email_lower_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_email_lower_check CHECK (email = lower(btrim(email)));

CREATE OR REPLACE FUNCTION public.librehr_auth_member_elsewhere(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  previous_lookup text := current_setting('librehr.identity_lookup', true);
  v_org uuid := NULLIF(current_setting('app.current_org', true), '')::uuid;
  v_member boolean;
BEGIN
  IF p_user_id IS NULL OR v_org IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('librehr.identity_lookup', 'on', true);
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.user_id = p_user_id AND m.organization_id = v_org
  ) INTO v_member;
  PERFORM set_config('librehr.identity_lookup', coalesce(previous_lookup, ''), true);
  IF NOT v_member THEN
    RETURN NULL;
  END IF;
  -- Active follows librehr_auth_membership: unexpired access, not a
  -- terminated employee whose last day has passed (0044).
  RETURN public.librehr_auth_sso_other_org_member(p_user_id, v_org);
END
$$;

CREATE OR REPLACE FUNCTION public.librehr_auth_reset_two_factor(p_email text)
RETURNS TABLE (user_id uuid, organization_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  previous_lookup text := current_setting('librehr.identity_lookup', true);
  v_user uuid;
BEGIN
  SELECT u.id INTO v_user
  FROM public.users u
  WHERE u.email = lower(btrim(p_email))
  FOR UPDATE;
  IF v_user IS NULL THEN
    RETURN;
  END IF;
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

  PERFORM set_config('librehr.identity_lookup', 'on', true);
  RETURN QUERY
    SELECT v_user, m.organization_id
    FROM public.memberships m
    WHERE m.user_id = v_user
    UNION ALL
    SELECT v_user, NULL::uuid
    WHERE NOT EXISTS (SELECT 1 FROM public.memberships m2 WHERE m2.user_id = v_user);
  PERFORM set_config('librehr.identity_lookup', coalesce(previous_lookup, ''), true);
END
$$;

REVOKE ALL ON FUNCTION public.librehr_auth_member_elsewhere(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_reset_two_factor(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    GRANT EXECUTE ON FUNCTION public.librehr_auth_member_elsewhere(uuid) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_reset_two_factor(text) TO librehr_app;
  END IF;
END $$;
