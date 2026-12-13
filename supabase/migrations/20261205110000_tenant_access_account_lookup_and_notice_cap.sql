-- Giving tenant access (POST /api/tenants/[id]/access, RFC mgm#197 § 6):
-- two follow-ups from the #217 review (#227).
--
-- 1. fn_auth_account_by_email: the account for an address in one query.
--    The route found an existing account by paging through the Auth admin
--    list, a request per thousand accounts, and gave up past fifty pages.
--    Like fn_auth_sign_in_target it reads auth.users, so it is SECURITY
--    DEFINER and executable by the service role only; unlike it, it answers
--    for an account whatever role rows it holds, because a grant gives a
--    unit to any account, and with no account it answers NULL, so the route
--    creates one. GoTrue stores addresses lowercased.
--
-- 2. tenant_access_notices and fn_tenant_access_notice_claim: a cap on the
--    access notices sent for one organization, counted in the database.
--    The route's own limit (tenant-access-limit.ts) counts grants per
--    manager in one process, so it starts again on every instance. The cap
--    is TENANT_ACCESS_NOTICES_PER_HOUR (100) notices an hour per
--    organization. Past it the access is still given and the route answers
--    email_sent: false, as it does for a notice that could not be sent, so
--    the cap limits the mail an organization's sender carries and never who
--    can sign in. The row is the claim, not proof of delivery: a notice that
--    then fails still counts. Rows older than a day are deleted as new ones
--    arrive. Only the service role reads or writes the table or runs the
--    claim, like auth_sign_in_requests (20261117030000).

-- ── 1. The account for an address ──────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_auth_account_by_email(_email TEXT)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id
  FROM auth.users u
  WHERE u.email = lower(btrim(_email))
    AND u.deleted_at IS NULL
  ORDER BY u.is_sso_user, u.created_at
  LIMIT 1;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_auth_account_by_email(TEXT) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_auth_account_by_email(TEXT) TO service_role;

COMMENT ON FUNCTION public.fn_auth_account_by_email(TEXT) IS
  'The Supabase Auth account for an address (compared lowercased), whatever role rows it holds, or NULL. Service role only (#227).';

-- ── 2. The per-organization notice cap ─────────────────────────────────

CREATE TABLE IF NOT EXISTS tenant_access_notices (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tenant_access_notices_org
  ON tenant_access_notices (org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tenant_access_notices_created
  ON tenant_access_notices (created_at);

ALTER TABLE tenant_access_notices ENABLE ROW LEVEL SECURITY;
-- No policies: nobody but the service role (which bypasses RLS) uses it.
REVOKE ALL ON tenant_access_notices FROM PUBLIC, anon, authenticated;
GRANT ALL ON tenant_access_notices TO service_role;

-- True, with a row recorded, when the organization has sent fewer than 100
-- notices in the past hour; false, with nothing recorded, otherwise. The
-- advisory lock serializes claims for one organization, so two concurrent
-- grants cannot both take the last place.

CREATE OR REPLACE FUNCTION public.fn_tenant_access_notice_claim(_org_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  -- TENANT_ACCESS_NOTICES_PER_HOUR; the route's tests and copy name no number.
  v_cap CONSTANT INTEGER := 100;
BEGIN
  IF _org_id IS NULL THEN
    RAISE EXCEPTION 'An organization is required.' USING ERRCODE = '22004';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('tenant_access_notice:' || _org_id::text, 0));

  DELETE FROM tenant_access_notices
  WHERE id IN (
    SELECT id FROM tenant_access_notices
    WHERE created_at < now() - interval '1 day'
    ORDER BY created_at
    LIMIT 100
  );

  IF (SELECT count(*) FROM tenant_access_notices
      WHERE org_id = _org_id AND created_at > now() - interval '1 hour') >= v_cap
  THEN
    RETURN FALSE;
  END IF;

  INSERT INTO tenant_access_notices (org_id) VALUES (_org_id);
  RETURN TRUE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_tenant_access_notice_claim(UUID) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_tenant_access_notice_claim(UUID) TO service_role;
