-- 0057_session_access_functions.sql
-- TEN-1 (D-10): the runtime role loses direct access to sessions.
--
-- Migration 0052 gave librehr_app SELECT, INSERT, UPDATE and DELETE on every
-- table outside the append-only list, sessions included. Nothing in the
-- application needs that: every session read already goes through the
-- identity functions (0019 onward). The remaining direct writes are moved
-- into SECURITY DEFINER functions here, each with one narrow job and
-- EXECUTE granted to librehr_app only:
--
--   librehr_auth_create_session          sign-in (password, 2FA, SSO)
--   librehr_auth_session_is_live         token check under a row lock
--   librehr_auth_delete_session          sign-out and failed binds
--   librehr_auth_revoke_user_sessions    all sessions, or all but one
--   librehr_auth_revoke_organization_sessions  sessions of one organization
--
-- Each function is the same SQL the caller ran before, so the behaviour
-- (locks, predicates, counts) does not change. sessions has no RLS, so the
-- owner's view is the same as the caller's.
--
-- Safe on a populated database: no rows change, only privileges and new
-- functions. Re-running is harmless (CREATE OR REPLACE, GRANT and REVOKE are
-- idempotent). Rollback: GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO
-- librehr_app and DROP the functions.

CREATE OR REPLACE FUNCTION public.librehr_auth_create_session(
  p_user_id uuid,
  p_email text,
  p_password_hash text,
  p_token_hash text,
  p_expires_at timestamptz,
  p_organization_id uuid,
  p_auth_method text,
  p_verified_secret text
)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  inserted integer;
BEGIN
  -- Same predicate as the former INSERT in the API adapter. The account
  -- lock (FOR SHARE) keeps a concurrent email or password change from
  -- landing between the check and the insert. A NULL password hash never
  -- matches, as before.
  INSERT INTO public.sessions (user_id, token, expires_at, organization_id, auth_method)
  SELECT u.id, p_token_hash, p_expires_at, p_organization_id, p_auth_method
  FROM public.users u
  WHERE u.id = p_user_id
    AND (p_auth_method = 'sso' OR (u.email = p_email
      AND u.password_hash = p_password_hash))
    AND (
      (NOT COALESCE(u.two_factor_enabled, false) AND p_verified_secret IS NULL)
      OR (u.two_factor_enabled AND p_verified_secret IS NOT NULL
          AND u.two_factor_secret = p_verified_secret)
    )
  FOR SHARE OF u;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END
$$;

-- True when the session is unexpired and belongs to the user. The row lock
-- lasts until the caller's transaction ends, which is what the token
-- route relies on when it issues a token for this session.
CREATE OR REPLACE FUNCTION public.librehr_auth_session_is_live(
  p_user_id uuid,
  p_token_hash text
)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM 1 FROM public.sessions s
  WHERE s.user_id = p_user_id AND s.token = p_token_hash AND s.expires_at > now()
  FOR KEY SHARE;
  RETURN FOUND;
END
$$;

CREATE OR REPLACE FUNCTION public.librehr_auth_delete_session(p_token_hash text)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH deleted AS (
    DELETE FROM public.sessions WHERE token = p_token_hash RETURNING 1
  ) SELECT count(*)::int FROM deleted;
$$;

-- p_keep_hash NULL revokes every session of the user; otherwise the one
-- session with that token hash is kept.
CREATE OR REPLACE FUNCTION public.librehr_auth_revoke_user_sessions(
  p_user_id uuid,
  p_keep_hash text
)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH deleted AS (
    DELETE FROM public.sessions
    WHERE user_id = p_user_id
      AND (p_keep_hash IS NULL OR token <> p_keep_hash)
    RETURNING 1
  ) SELECT count(*)::int FROM deleted;
$$;

-- Sessions bound to the organization, and sessions not yet bound to any
-- organization (they may resolve to its membership on first use). It works
-- only inside that organization's tenant transaction (app.current_org), so
-- a caller cannot reach another organization's sessions through it.
CREATE OR REPLACE FUNCTION public.librehr_auth_revoke_organization_sessions(
  p_user_id uuid,
  p_organization_id uuid
)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  revoked integer;
BEGIN
  IF NULLIF(current_setting('app.current_org', true), '') IS DISTINCT FROM p_organization_id::text THEN
    RAISE EXCEPTION 'organization context required' USING ERRCODE = '42501';
  END IF;
  WITH deleted AS (
    DELETE FROM public.sessions
    WHERE user_id = p_user_id
      AND (organization_id = p_organization_id OR organization_id IS NULL)
    RETURNING 1
  ) SELECT count(*)::int INTO revoked FROM deleted;
  RETURN revoked;
END
$$;

REVOKE ALL ON FUNCTION public.librehr_auth_create_session(uuid, text, text, text, timestamptz, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_session_is_live(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_delete_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_revoke_user_sessions(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_revoke_organization_sessions(uuid, uuid) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    GRANT EXECUTE ON FUNCTION public.librehr_auth_create_session(uuid, text, text, text, timestamptz, uuid, text, text) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_session_is_live(uuid, text) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_delete_session(text) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_revoke_user_sessions(uuid, text) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_revoke_organization_sessions(uuid, uuid) TO librehr_app;
    -- The runtime role keeps no direct privilege on sessions. The functions
    -- above are the only path to it.
    REVOKE ALL ON TABLE public.sessions FROM librehr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'openhr_app') THEN
    REVOKE ALL ON TABLE public.sessions FROM openhr_app;
  END IF;
END
$$;
