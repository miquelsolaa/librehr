-- AUTH-001 (#185): pending changes to the global login identity. These
-- links never reach email verification or password reset handlers.
CREATE TABLE public.login_email_change_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  new_email text NOT NULL,
  credential_fingerprint text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX login_email_change_tokens_user_idx
  ON public.login_email_change_tokens (user_id, created_at);
CREATE INDEX login_email_change_tokens_expiry_idx
  ON public.login_email_change_tokens (expires_at);

-- Checking the password is the API's responsibility. The fingerprint binds
-- its check to an unchanged credential under the account lock, including
-- if a password reset or another change finished while it was verifying.
-- Request and confirmation take the users lock before touching any tokens.
CREATE FUNCTION public.librehr_auth_issue_login_email_change(
  p_user_id uuid,
  p_session_hash text,
  p_password_fingerprint text,
  p_new_email text,
  p_token_hash text
)
RETURNS TABLE(outcome text, previous_email text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_email text;
  v_password_hash text;
BEGIN
  SELECT u.email, u.password_hash INTO v_email, v_password_hash
  FROM public.users u WHERE u.id = p_user_id FOR UPDATE;
  IF v_password_hash IS NULL OR p_password_fingerprint IS DISTINCT FROM
    encode(sha256(convert_to(v_password_hash, 'UTF8')), 'hex') OR NOT EXISTS (
      SELECT 1 FROM public.sessions s
      WHERE s.user_id = p_user_id AND s.token = p_session_hash
        AND s.expires_at > now()
    ) THEN
    RETURN QUERY SELECT 'invalid_credentials'::text, NULL::text;
    RETURN;
  END IF;

  IF lower(v_email) = p_new_email THEN
    RETURN QUERY SELECT 'unchanged'::text, NULL::text;
    RETURN;
  END IF;

  IF (
    SELECT count(*) FROM public.login_email_change_tokens t
    WHERE t.user_id = p_user_id AND t.created_at > now() - interval '1 hour'
  ) >= 3 THEN
    RETURN QUERY SELECT 'capped'::text, NULL::text;
    RETURN;
  END IF;

  UPDATE public.login_email_change_tokens SET used_at = now()
  WHERE user_id = p_user_id AND used_at IS NULL;
  INSERT INTO public.login_email_change_tokens
    (user_id, new_email, credential_fingerprint, token_hash, expires_at)
  VALUES (
    p_user_id, p_new_email,
    encode(sha256(convert_to(v_email || chr(10) || v_password_hash, 'UTF8')), 'hex'),
    p_token_hash, now() + interval '1 hour'
  );
  RETURN QUERY SELECT 'issued'::text, v_email;
END
$$;

-- Bind the proof of the new mailbox to a live session of the account that
-- requested it. Cross-account, absent, expired and spent links look alike.
-- The unique index arbitrates simultaneous changes to the same address.
CREATE FUNCTION public.librehr_auth_confirm_login_email_change(
  p_user_id uuid,
  p_session_hash text,
  p_token_hash text
)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_email text;
  v_password_hash text;
  v_new_email text;
  v_org record;
  previous_lookup text := current_setting('librehr.identity_lookup', true);
  previous_org text := current_setting('app.current_org', true);
  previous_user text := current_setting('app.current_user', true);
BEGIN
  SELECT u.email, u.password_hash INTO v_email, v_password_hash
  FROM public.users u WHERE u.id = p_user_id FOR UPDATE;
  IF v_password_hash IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.sessions s
    WHERE s.user_id = p_user_id AND s.token = p_session_hash
      AND s.expires_at > now()
  ) THEN
    RETURN 'invalid';
  END IF;

  SELECT t.new_email INTO v_new_email FROM public.login_email_change_tokens t
  WHERE t.user_id = p_user_id AND t.token_hash = p_token_hash
    AND t.used_at IS NULL AND t.expires_at > now()
    AND t.credential_fingerprint =
      encode(sha256(convert_to(v_email || chr(10) || v_password_hash, 'UTF8')), 'hex')
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'invalid';
  END IF;

  -- Existing accounts can predate case-normalized sign-in. New addresses
  -- are normalized at the API boundary, and concurrent normalized writes
  -- still contend on the existing unique index.
  IF EXISTS (SELECT 1 FROM public.users u WHERE lower(u.email) = v_new_email) THEN
    RETURN 'conflict';
  END IF;
  BEGIN
    UPDATE public.users SET email = v_new_email, email_verified = true, updated_at = now()
    WHERE id = p_user_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN 'conflict';
  END;

  UPDATE public.login_email_change_tokens SET used_at = now()
  WHERE user_id = p_user_id AND used_at IS NULL;
  -- Reset links issued to the old address no longer prove mailbox control.
  UPDATE public.password_reset_tokens SET used_at = now()
  WHERE user_id = p_user_id AND used_at IS NULL;
  UPDATE public.email_verification_tokens SET used_at = now()
  WHERE user_id = p_user_id AND used_at IS NULL;
  DELETE FROM public.sessions WHERE user_id = p_user_id;

  PERFORM set_config('librehr.identity_lookup', 'on', true);
  PERFORM set_config('app.current_user', p_user_id::text, true);
  FOR v_org IN
    SELECT organization_id, bool_or(member) AS member
    FROM (
      SELECT m.organization_id, true AS member FROM public.memberships m
      WHERE m.user_id = p_user_id
      UNION ALL
      SELECT pat.organization_id, false AS member FROM public.personal_access_tokens pat
      WHERE pat.user_id = p_user_id
    ) AS organizations
    GROUP BY organization_id ORDER BY organization_id
  LOOP
    PERFORM set_config('app.current_org', v_org.organization_id::text, true);
    DELETE FROM public.personal_access_tokens
    WHERE user_id = p_user_id AND organization_id = v_org.organization_id;
    IF v_org.member THEN
      INSERT INTO public.audit_log
        (organization_id, actor_id, action, resource_type, resource_id, metadata)
      VALUES (v_org.organization_id, p_user_id, 'auth.email_changed', 'user', p_user_id, '{}'::jsonb);
    END IF;
  END LOOP;
  PERFORM set_config('librehr.identity_lookup', coalesce(previous_lookup, ''), true);
  PERFORM set_config('app.current_org', coalesce(previous_org, ''), true);
  PERFORM set_config('app.current_user', coalesce(previous_user, ''), true);

  RETURN 'confirmed';
END
$$;

-- The worker inherits the application role. Give both an expiry-only
-- operation rather than direct access to addresses or unexpired links.
CREATE FUNCTION public.librehr_sweep_expired_login_email_changes()
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH deleted AS (
    DELETE FROM public.login_email_change_tokens WHERE expires_at <= now() RETURNING 1
  ) SELECT count(*)::int FROM deleted;
$$;

REVOKE ALL ON TABLE public.login_email_change_tokens FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_sweep_expired_login_email_changes() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_issue_login_email_change(uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_confirm_login_email_change(uuid, text, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    REVOKE ALL ON TABLE public.login_email_change_tokens FROM librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_sweep_expired_login_email_changes() TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_issue_login_email_change(uuid, text, text, text, text)
      TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_confirm_login_email_change(uuid, text, text)
      TO librehr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'openhr_app') THEN
    REVOKE ALL ON TABLE public.login_email_change_tokens FROM openhr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_worker') THEN
    REVOKE ALL ON TABLE public.login_email_change_tokens FROM librehr_worker;
  END IF;
END
$$;
