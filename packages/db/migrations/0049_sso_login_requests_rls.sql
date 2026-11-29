-- 0049_sso_login_requests_rls.sql
-- AUTH-004 (Business edition): lock sso_login_requests behind SECURITY
-- DEFINER functions and forced RLS.
--
-- Migration 0044 left sso_login_requests without RLS and let the runtime role
-- (librehr_app) SELECT, INSERT and DELETE it directly. The table holds the
-- PKCE code_verifier and the nonce of every sign-in in progress, for every
-- organization, so a compromised or buggy API query could read them across
-- tenants. It was the only public table with organization_id and no RLS.
--
-- This migration:
--
-- 1. Adds librehr_auth_sso_begin, a SECURITY DEFINER function (pattern of
--    0019/0044/0045: search_path pinned, names schema-qualified, settings
--    restored before returning, EXECUTE for librehr_app only). It purges
--    requests older than one day (the retention 0044 documents) and inserts
--    the new request, after checking that the configuration belongs to the
--    organization and is enabled.
-- 2. Enables and forces RLS on the table with the ordinary tenant isolation
--    policy, plus a policy for the function owner (librehr_owner) that only
--    applies while `librehr.sso_login` is 'on'. Only the begin, consume and
--    resolve functions switch it on, as 0045 does for
--    `librehr.export_dispatch`. FORCE RLS binds the owner too, so without
--    this policy the functions would see no rows.
-- 3. Revokes every table privilege from the runtime roles. All access goes
--    through librehr_auth_sso_begin, librehr_auth_sso_consume and
--    librehr_auth_sso_resolve_user.
-- 4. Replaces librehr_auth_sso_consume and librehr_auth_sso_resolve_user so
--    they switch `librehr.sso_login` on around their reads and writes of the
--    table. Their outcomes and signatures do not change.
--
-- Data: purely additive. Rows are not touched, so sign-ins in progress
-- (10-minute lifetime) can still complete after the upgrade.
--
-- Rollback: drop librehr_auth_sso_begin, drop the policies
-- sso_login_requests_flow and tenant_isolation_policy on sso_login_requests,
-- ALTER TABLE sso_login_requests NO FORCE / DISABLE ROW LEVEL SECURITY,
-- re-grant SELECT, INSERT, DELETE to librehr_app and re-run the two function
-- definitions of 0044.

-- 1. Row level security.
ALTER TABLE "sso_login_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sso_login_requests" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation_policy" ON "sso_login_requests";
CREATE POLICY "tenant_isolation_policy" ON "sso_login_requests"
  FOR ALL
  USING (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid);

-- The sign-in flow runs before any tenant context exists. This policy opens
-- the table to the functions' owner only while `librehr.sso_login` is 'on'.
-- It never applies to librehr_app, which has no table privileges anyway.
DROP POLICY IF EXISTS "sso_login_requests_flow" ON "sso_login_requests";
CREATE POLICY "sso_login_requests_flow" ON "sso_login_requests"
  FOR ALL TO CURRENT_USER
  USING (current_setting('librehr.sso_login', true) = 'on')
  WITH CHECK (current_setting('librehr.sso_login', true) = 'on');

-- 2. No direct access for the runtime roles.
DO $$
DECLARE
  runtime_role text;
BEGIN
  FOREACH runtime_role IN ARRAY ARRAY['librehr_app', 'openhr_app'] LOOP
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = runtime_role) THEN
      EXECUTE format('REVOKE ALL ON "sso_login_requests" FROM %I', runtime_role);
    END IF;
  END LOOP;
END $$;
REVOKE ALL ON "sso_login_requests" FROM PUBLIC;

-- 3. Starts a sign-in: purges requests older than one day and stores the new
-- one. Refuses (no_data_found) a configuration that does not belong to the
-- organization or is disabled, and (invalid_parameter_value) an empty state
-- hash or a lifetime outside 1..3600 seconds. The issuer and client id are a
-- snapshot: librehr_auth_sso_consume refuses the request if the configuration
-- changed meanwhile.
CREATE OR REPLACE FUNCTION public.librehr_auth_sso_begin(
  p_state_hash text,
  p_organization_id uuid,
  p_sso_configuration_id uuid,
  p_issuer_url text,
  p_client_id text,
  p_nonce text,
  p_code_verifier text,
  p_locale text,
  p_ttl_seconds integer
)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  previous_lookup text := current_setting('librehr.identity_lookup', true);
  previous_flow text := current_setting('librehr.sso_login', true);
  v_config_ok boolean;
BEGIN
  IF p_state_hash IS NULL OR length(p_state_hash) = 0 THEN
    RAISE EXCEPTION 'librehr_auth_sso_begin needs a state hash'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_ttl_seconds IS NULL OR p_ttl_seconds < 1 OR p_ttl_seconds > 3600 THEN
    RAISE EXCEPTION 'librehr_auth_sso_begin lifetime out of range'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM set_config('librehr.identity_lookup', 'on', true);
  SELECT EXISTS (
    SELECT 1
    FROM public.sso_configurations c
    WHERE c.id = p_sso_configuration_id
      AND c.organization_id = p_organization_id
      AND c.enabled
  ) INTO v_config_ok;
  PERFORM set_config('librehr.identity_lookup', coalesce(previous_lookup, ''), true);

  IF NOT v_config_ok THEN
    RAISE EXCEPTION 'librehr_auth_sso_begin: SSO configuration unavailable'
      USING ERRCODE = 'no_data_found';
  END IF;

  PERFORM set_config('librehr.sso_login', 'on', true);
  DELETE FROM public.sso_login_requests r
  WHERE r.created_at < now() - interval '1 day';
  INSERT INTO public.sso_login_requests (
    state_hash, organization_id, sso_configuration_id, issuer_url,
    client_id, nonce, code_verifier, locale, expires_at
  ) VALUES (
    p_state_hash, p_organization_id, p_sso_configuration_id, p_issuer_url,
    p_client_id, p_nonce, p_code_verifier, p_locale,
    now() + make_interval(secs => p_ttl_seconds)
  );
  PERFORM set_config('librehr.sso_login', coalesce(previous_flow, ''), true);
END
$$;

-- 4a. librehr_auth_sso_consume (0044), now reading the request with
-- `librehr.sso_login` on. The flag is restored right after the UPDATE: the
-- rest of the function works on the row already in memory.
CREATE OR REPLACE FUNCTION librehr_auth_sso_consume(p_state_hash text)
RETURNS TABLE (
  outcome text,
  organization_id uuid,
  sso_configuration_id uuid,
  provider text,
  issuer_url text,
  client_id text,
  client_secret text,
  allowed_domains jsonb,
  nonce text,
  code_verifier text,
  locale text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  previous_lookup text := current_setting('librehr.identity_lookup', true);
  previous_flow text := current_setting('librehr.sso_login', true);
  v_req public.sso_login_requests%ROWTYPE;
  v_config public.sso_configurations%ROWTYPE;
  v_found boolean;
BEGIN
  IF p_state_hash IS NULL OR length(p_state_hash) = 0 THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::text,
      NULL::text, NULL::text, NULL::text, NULL::jsonb, NULL::text, NULL::text,
      NULL::text;
    RETURN;
  END IF;

  PERFORM set_config('librehr.sso_login', 'on', true);
  UPDATE public.sso_login_requests r
  SET consumed_at = now()
  WHERE r.state_hash = p_state_hash AND r.consumed_at IS NULL
  RETURNING r.* INTO v_req;
  v_found := FOUND;
  PERFORM set_config('librehr.sso_login', coalesce(previous_flow, ''), true);

  IF NOT v_found THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::text,
      NULL::text, NULL::text, NULL::text, NULL::jsonb, NULL::text, NULL::text,
      NULL::text;
    RETURN;
  END IF;

  IF v_req.expires_at <= now() THEN
    RETURN QUERY SELECT 'expired'::text, v_req.organization_id, NULL::uuid,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb, NULL::text,
      NULL::text, v_req.locale;
    RETURN;
  END IF;

  PERFORM set_config('librehr.identity_lookup', 'on', true);
  SELECT c.* INTO v_config
  FROM public.sso_configurations c
  WHERE c.id = v_req.sso_configuration_id
    AND c.organization_id = v_req.organization_id
    AND c.enabled
    AND c.issuer_url = v_req.issuer_url
    AND c.client_id = v_req.client_id;
  PERFORM set_config('librehr.identity_lookup', coalesce(previous_lookup, ''), true);

  IF v_config.id IS NULL THEN
    RETURN QUERY SELECT 'unavailable'::text, v_req.organization_id, NULL::uuid,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb, NULL::text,
      NULL::text, v_req.locale;
    RETURN;
  END IF;

  RETURN QUERY SELECT 'ok'::text, v_req.organization_id, v_config.id,
    v_config.provider, v_config.issuer_url, v_config.client_id,
    v_config.client_secret, v_config.allowed_domains, v_req.nonce,
    v_req.code_verifier, v_req.locale;
END
$$;

-- 4b. librehr_auth_sso_resolve_user (0044), now locking and completing the
-- request with `librehr.sso_login` on. Unchanged otherwise.
CREATE OR REPLACE FUNCTION librehr_auth_sso_resolve_user(
  p_state_hash text,
  p_issuer text,
  p_subject text,
  p_email text
)
RETURNS TABLE (outcome text, user_id uuid, organization_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  previous_lookup text := current_setting('librehr.identity_lookup', true);
  previous_org text := current_setting('app.current_org', true);
  previous_flow text := current_setting('librehr.sso_login', true);
  v_req public.sso_login_requests%ROWTYPE;
  v_found boolean;
  v_domains jsonb;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_domain text;
  v_user uuid;
  v_linked uuid;
  v_outcome text;
BEGIN
  PERFORM set_config('librehr.sso_login', 'on', true);
  SELECT r.* INTO v_req
  FROM public.sso_login_requests r
  WHERE r.state_hash = p_state_hash
    AND r.consumed_at IS NOT NULL
    AND r.completed_at IS NULL
    AND r.consumed_at > now() - interval '10 minutes'
  FOR UPDATE;
  v_found := FOUND;
  IF v_found THEN
    UPDATE public.sso_login_requests SET completed_at = now()
    WHERE id = v_req.id;
  END IF;
  PERFORM set_config('librehr.sso_login', coalesce(previous_flow, ''), true);

  IF NOT v_found THEN
    RETURN QUERY SELECT 'expired'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  v_domain := substring(v_email FROM '^[^@]+@([^@]+)$');
  IF p_issuer IS DISTINCT FROM v_req.issuer_url
     OR p_subject IS NULL OR length(p_subject) = 0
     OR v_domain IS NULL THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  PERFORM set_config('librehr.identity_lookup', 'on', true);
  SELECT c.allowed_domains INTO v_domains
  FROM public.sso_configurations c
  WHERE c.id = v_req.sso_configuration_id
    AND c.organization_id = v_req.organization_id
    AND c.enabled
    AND c.issuer_url = v_req.issuer_url
    AND c.client_id = v_req.client_id;
  IF NOT FOUND THEN
    v_outcome := 'unavailable';
  END IF;
  PERFORM set_config('librehr.identity_lookup', coalesce(previous_lookup, ''), true);

  -- Same normalization as librehr_auth_sso_config (0019).
  IF v_outcome IS NULL AND (
    jsonb_typeof(v_domains) IS DISTINCT FROM 'array' OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(v_domains) AS d(domain)
      WHERE regexp_replace(lower(btrim(d.domain)), '^@', '') = v_domain
    )
  ) THEN
    v_outcome := 'domain_not_allowed';
  END IF;
  IF v_outcome IS NOT NULL THEN
    RETURN QUERY SELECT v_outcome, NULL::uuid, v_req.organization_id;
    RETURN;
  END IF;

  PERFORM set_config('app.current_org', v_req.organization_id::text, true);

  SELECT i.user_id INTO v_linked
  FROM public.sso_identities i
  WHERE i.organization_id = v_req.organization_id
    AND i.issuer = v_req.issuer_url
    AND i.subject = p_subject;

  IF v_linked IS NOT NULL THEN
    v_user := v_linked;
  ELSE
    -- Exact match first (users.email is unique); a case-insensitive match
    -- only when it is unambiguous.
    SELECT u.id INTO v_user FROM public.users u WHERE u.email = btrim(p_email);
    IF v_user IS NULL THEN
      SELECT min(u.id::text)::uuid INTO v_user
      FROM public.users u
      WHERE lower(u.email) = v_email
      HAVING count(*) = 1;
    END IF;
  END IF;

  IF v_user IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.librehr_auth_membership(v_user, v_req.organization_id)
  ) THEN
    v_outcome := 'no_account';
  ELSIF public.librehr_auth_sso_other_org_member(v_user, v_req.organization_id) THEN
    -- Applies to the subject match too: an existing link does not make the
    -- other organization's credentials any safer.
    v_outcome := 'multi_org_account';
  ELSIF v_linked IS NOT NULL THEN
    UPDATE public.sso_identities SET last_login_at = now()
    WHERE organization_id = v_req.organization_id
      AND issuer = v_req.issuer_url
      AND subject = p_subject;
    v_outcome := 'ok';
  ELSIF EXISTS (
    SELECT 1 FROM public.sso_identities i
    WHERE i.organization_id = v_req.organization_id
      AND i.issuer = v_req.issuer_url
      AND i.user_id = v_user
  ) THEN
    v_outcome := 'identity_conflict';
  ELSE
    -- A concurrent first sign-in may have linked meanwhile: no error, the
    -- outcome follows whichever link now exists.
    INSERT INTO public.sso_identities
      (organization_id, user_id, issuer, subject)
    VALUES (v_req.organization_id, v_user, v_req.issuer_url, p_subject)
    ON CONFLICT DO NOTHING;
    SELECT i.user_id INTO v_linked
    FROM public.sso_identities i
    WHERE i.organization_id = v_req.organization_id
      AND i.issuer = v_req.issuer_url
      AND i.subject = p_subject;
    v_outcome := CASE WHEN v_linked = v_user THEN 'ok' ELSE 'identity_conflict' END;
  END IF;

  PERFORM set_config('app.current_org', coalesce(previous_org, ''), true);

  IF v_outcome = 'ok' THEN
    RETURN QUERY SELECT v_outcome, v_user, v_req.organization_id;
  ELSE
    RETURN QUERY SELECT v_outcome, NULL::uuid, v_req.organization_id;
  END IF;
END
$$;

-- 5. Grants and ownership. Only the runtime role may start a sign-in. When
-- migrations run as another role (the bootstrap superuser on an older
-- install), hand the new function and the flow policy to librehr_owner, as
-- 0020 and 0045 do. A no-op when librehr_owner runs migrations.
REVOKE ALL ON FUNCTION public.librehr_auth_sso_begin(
  text, uuid, uuid, text, text, text, text, text, integer
) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_owner') THEN
    IF current_user <> 'librehr_owner'
       AND pg_catalog.pg_has_role(current_user, 'librehr_owner', 'MEMBER') THEN
      ALTER FUNCTION public.librehr_auth_sso_begin(
        text, uuid, uuid, text, text, text, text, text, integer
      ) OWNER TO librehr_owner;
    END IF;
    ALTER POLICY "sso_login_requests_flow" ON "sso_login_requests"
      TO librehr_owner;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    GRANT EXECUTE ON FUNCTION public.librehr_auth_sso_begin(
      text, uuid, uuid, text, text, text, text, text, integer
    ) TO librehr_app;
  END IF;
END $$;

COMMENT ON TABLE "sso_login_requests" IS
  'AUTH-004: single-use OIDC sign-in requests; state_hash is the SHA-256 of the state value. RLS forced; reached only through librehr_auth_sso_begin/consume/resolve_user (0049).';
