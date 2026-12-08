-- 0058_token_access_functions.sql
-- TEN-1 (D-10): the runtime role loses direct access to the password reset
-- and email verification token tables. login_email_change_tokens already
-- had this (0056).
--
-- Each statement the API ran directly moves into a SECURITY DEFINER function
-- with the same predicates and lock order (users row first, then tokens, as
-- in librehr_auth_reset_password and librehr_auth_verify_email):
--
--   librehr_auth_issue_password_reset           issue a link (per-account cap)
--   librehr_auth_issue_email_verification       issue a link (per-account cap)
--   librehr_auth_email_verification_link        the live link for a token hash
--   librehr_auth_recover_account                reset password, end sessions, spend links
--   librehr_sweep_password_reset_tokens(days)   retention sweep (worker)
--   librehr_sweep_email_verification_tokens(days) retention sweep (worker)
--
-- The worker inherits librehr_app, so it reaches the sweeps through the same
-- EXECUTE grant. Nothing here changes a row, and the tables keep their
-- columns and indexes. Safe on a populated database and safe to re-run.
-- Rollback: GRANT SELECT, INSERT, UPDATE, DELETE ON both tables TO librehr_app
-- and DROP the functions.

-- The caller passes the account and password hash it observed. The users row
-- lock is taken before the tokens are counted, and the observed hash must
-- still match, so a request in flight cannot issue a link after a recovery
-- or a password change finished while it waited for the lock.
CREATE OR REPLACE FUNCTION public.librehr_auth_issue_password_reset(
  p_user_id uuid,
  p_email text,
  p_password_hash text,
  p_token_hash text,
  p_max_per_hour integer
)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_recent integer;
BEGIN
  -- Links go only to confirmed addresses of accounts with a password
  -- (AUTH-001). Accounts without one sign in only through single sign-on.
  PERFORM 1 FROM public.users u
  WHERE u.id = p_user_id AND u.email = p_email
    AND u.password_hash = p_password_hash AND u.email_verified
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::int INTO v_recent FROM public.password_reset_tokens t
  WHERE t.user_id = p_user_id AND t.created_at > now() - interval '1 hour';
  IF v_recent >= p_max_per_hour THEN
    RETURN NULL;
  END IF;

  UPDATE public.password_reset_tokens SET used_at = now()
  WHERE user_id = p_user_id AND used_at IS NULL;
  INSERT INTO public.password_reset_tokens (user_id, token_hash, expires_at)
  VALUES (p_user_id, p_token_hash, now() + interval '1 hour');
  RETURN p_user_id;
END
$$;

-- Returns the address the link was issued for, or NULL when the account is
-- unknown, already verified or over its hourly cap.
CREATE OR REPLACE FUNCTION public.librehr_auth_issue_email_verification(
  p_user_id uuid,
  p_token_hash text,
  p_ttl_seconds double precision,
  p_max_per_hour integer
)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_email text;
  v_recent integer;
BEGIN
  -- Retention (migration 0043): links older than 30 days are all spent or
  -- expired; delete them on every request.
  DELETE FROM public.email_verification_tokens
  WHERE created_at < now() - interval '30 days';

  SELECT u.email INTO v_email FROM public.users u
  WHERE u.id = p_user_id AND NOT u.email_verified
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::int INTO v_recent FROM public.email_verification_tokens t
  WHERE t.user_id = p_user_id AND t.created_at > now() - interval '1 hour';
  IF v_recent >= p_max_per_hour THEN
    RETURN NULL;
  END IF;

  UPDATE public.email_verification_tokens SET used_at = now()
  WHERE user_id = p_user_id AND used_at IS NULL;
  INSERT INTO public.email_verification_tokens (user_id, email, token_hash, expires_at)
  VALUES (p_user_id, v_email, p_token_hash, now() + make_interval(secs => p_ttl_seconds));
  RETURN v_email;
END
$$;

-- The unspent, unexpired link for a token hash, when it still matches the
-- address it was issued for. The caller checks the password, then calls
-- librehr_auth_verify_email, which re-checks the token under lock.
CREATE OR REPLACE FUNCTION public.librehr_auth_email_verification_link(p_token_hash text)
RETURNS TABLE(user_id uuid, password_hash text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
    SELECT t.user_id, u.password_hash
    FROM public.email_verification_tokens t
    JOIN public.users u ON u.id = t.user_id
    WHERE t.token_hash = p_token_hash
      AND t.used_at IS NULL
      AND t.expires_at > now()
      AND t.email = u.email
    LIMIT 1;
END
$$;

-- Operator account recovery (recover-account CLI): sets the password, ends
-- every session and spends the open reset links, in one statement. Returns
-- the user id, or NULL for an unknown email. Token revocation and audit stay
-- with the caller (librehr_revoke_user_tokens, migration 0039).
CREATE OR REPLACE FUNCTION public.librehr_auth_recover_account(
  p_email text,
  p_password_hash text
)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user uuid;
BEGIN
  UPDATE public.users SET password_hash = p_password_hash, updated_at = now()
  WHERE email = p_email
  RETURNING id INTO v_user;
  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;
  DELETE FROM public.sessions WHERE user_id = v_user;
  UPDATE public.password_reset_tokens SET used_at = now()
  WHERE user_id = v_user AND used_at IS NULL;
  RETURN v_user;
END
$$;

CREATE OR REPLACE FUNCTION public.librehr_sweep_password_reset_tokens(p_older_than_days integer)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH deleted AS (
    DELETE FROM public.password_reset_tokens
    WHERE created_at < now() - make_interval(days => p_older_than_days)
    RETURNING 1
  ) SELECT count(*)::int FROM deleted;
$$;

CREATE OR REPLACE FUNCTION public.librehr_sweep_email_verification_tokens(p_older_than_days integer)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH deleted AS (
    DELETE FROM public.email_verification_tokens
    WHERE created_at < now() - make_interval(days => p_older_than_days)
    RETURNING 1
  ) SELECT count(*)::int FROM deleted;
$$;

REVOKE ALL ON FUNCTION public.librehr_auth_issue_password_reset(uuid, text, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_issue_email_verification(uuid, text, double precision, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_email_verification_link(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_recover_account(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_sweep_password_reset_tokens(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_sweep_email_verification_tokens(integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    GRANT EXECUTE ON FUNCTION public.librehr_auth_issue_password_reset(uuid, text, text, text, integer) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_issue_email_verification(uuid, text, double precision, integer) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_email_verification_link(text) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_recover_account(text, text) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_sweep_password_reset_tokens(integer) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_sweep_email_verification_tokens(integer) TO librehr_app;
    REVOKE ALL ON TABLE public.password_reset_tokens FROM librehr_app;
    REVOKE ALL ON TABLE public.email_verification_tokens FROM librehr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'openhr_app') THEN
    REVOKE ALL ON TABLE public.password_reset_tokens FROM openhr_app;
    REVOKE ALL ON TABLE public.email_verification_tokens FROM openhr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_worker') THEN
    REVOKE ALL ON TABLE public.password_reset_tokens FROM librehr_worker;
    REVOKE ALL ON TABLE public.email_verification_tokens FROM librehr_worker;
  END IF;
END
$$;
