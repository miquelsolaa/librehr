-- 0071_session_management_functions.sql
-- AUTH-002: a signed-in user lists their own active sessions and revokes one
-- of them by id. The runtime role has no direct privilege on sessions (0057),
-- and the existing functions only find a session by its token hash, so the
-- two functions below are the narrow path for this feature:
--
--   librehr_auth_list_user_sessions   active sessions of one user (no tokens,
--                                     no addresses, no user agents)
--   librehr_auth_revoke_user_session  one session of one user, by id
--
-- Both filter on the user id the API passes (taken from the authenticated
-- session). The functions do not check the caller: the API is the
-- authorization point, and librehr_app may call them for any user id, the
-- same trust as librehr_auth_revoke_user_sessions in 0057. Sessions belong to
-- a person, not to an organization: a session opened in another organization
-- of the same user is listed and can be ended (D-28). The current session is
-- identified by its token hash, which never leaves the database: the
-- functions return only a boolean flag.
--
-- Safe on a populated database: no rows change and no existing privilege
-- changes. EXECUTE is granted to librehr_app on the two new functions and
-- revoked from PUBLIC. Re-running is harmless.
-- Rollback: revert the API routes that call these functions first (GET and
-- DELETE /v1/auth/sessions), then DROP both functions. Dropping them while the
-- routes are deployed makes those requests fail.

CREATE OR REPLACE FUNCTION public.librehr_auth_list_user_sessions(
  p_user_id uuid,
  p_current_hash text
)
RETURNS TABLE(id uuid, created_at timestamptz, expires_at timestamptz, is_current boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.id, s.created_at, s.expires_at, (s.token = p_current_hash) AS is_current
  FROM public.sessions s
  WHERE s.user_id = p_user_id
    AND s.expires_at > now()
  ORDER BY s.created_at DESC, s.id;
$$;

-- Deletes the session when it belongs to the user. Returns one row: `revoked`
-- is false when no session of this user has that id (unknown, someone
-- else's, or already gone), and `was_current` tells the caller whether the
-- ended session is the one making the request, so it can clear the cookie.
CREATE OR REPLACE FUNCTION public.librehr_auth_revoke_user_session(
  p_user_id uuid,
  p_session_id uuid,
  p_current_hash text
)
RETURNS TABLE(revoked boolean, was_current boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH deleted AS (
    DELETE FROM public.sessions s
    WHERE s.id = p_session_id AND s.user_id = p_user_id
    RETURNING s.token
  )
  SELECT count(*) > 0 AS revoked,
         COALESCE(bool_or(d.token = p_current_hash), false) AS was_current
  FROM deleted d;
$$;

REVOKE ALL ON FUNCTION public.librehr_auth_list_user_sessions(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.librehr_auth_revoke_user_session(uuid, uuid, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    GRANT EXECUTE ON FUNCTION public.librehr_auth_list_user_sessions(uuid, text) TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_revoke_user_session(uuid, uuid, text) TO librehr_app;
  END IF;
END
$$;
