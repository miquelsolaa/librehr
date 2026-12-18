-- LEA-009: secret calendar subscription URLs. Calendar apps that subscribe
-- to a URL send neither the session cookie nor a Bearer header, so each user
-- may hold one revocable feed token per organization. Only its SHA-256 hash
-- is stored; the plain token is shown once, when it is created.
CREATE TABLE calendar_feed_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.current_org', true), '')::uuid REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  UNIQUE (organization_id, user_id)
);
CREATE INDEX calendar_feed_tokens_user_idx ON calendar_feed_tokens (user_id);
ALTER TABLE calendar_feed_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_feed_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY calendar_feed_tokens_tenant_isolation ON calendar_feed_tokens FOR ALL
  USING (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid);
-- Read before any tenant context exists, only inside the lookup below (same
-- pattern as the 0019 identity lookups).
CREATE POLICY calendar_feed_tokens_identity_lookup ON calendar_feed_tokens FOR SELECT TO CURRENT_USER
  USING (current_setting('librehr.identity_lookup', true) = 'on');

-- The owner of a feed token, if the token exists and its owner may still
-- sign in to the token's organization (librehr_auth_membership: membership
-- not expired, employee not terminated). Returns no row otherwise.
CREATE FUNCTION public.librehr_auth_calendar_feed_token(p_token_hash text)
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  user_id uuid,
  email text,
  user_name text,
  role text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE previous text := current_setting('librehr.identity_lookup', true);
BEGIN
  PERFORM set_config('librehr.identity_lookup', 'on', true);
  RETURN QUERY
    SELECT t.id, t.organization_id, t.user_id, u.email, u.name, m.role
    FROM public.calendar_feed_tokens t
    JOIN public.users u ON u.id = t.user_id
    CROSS JOIN LATERAL public.librehr_auth_membership(t.user_id, t.organization_id) m
    WHERE t.token_hash = p_token_hash
    LIMIT 1;
  PERFORM set_config('librehr.identity_lookup', coalesce(previous, ''), true);
END $$;
REVOKE ALL ON FUNCTION public.librehr_auth_calendar_feed_token(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_owner') THEN
    IF current_user <> 'librehr_owner' AND pg_has_role(current_user, 'librehr_owner', 'MEMBER') THEN
      ALTER TABLE public.calendar_feed_tokens OWNER TO librehr_owner;
      ALTER FUNCTION public.librehr_auth_calendar_feed_token(text) OWNER TO librehr_owner;
    END IF;
    ALTER POLICY calendar_feed_tokens_identity_lookup ON calendar_feed_tokens TO librehr_owner;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'librehr_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON calendar_feed_tokens TO librehr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_calendar_feed_token(text) TO librehr_app;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'openhr_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON calendar_feed_tokens TO openhr_app;
    GRANT EXECUTE ON FUNCTION public.librehr_auth_calendar_feed_token(text) TO openhr_app;
  END IF;
END $$;
