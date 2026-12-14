-- The ERPNext plugin's records (RFC #494 § 3.1, § 4.3, § 5.1; ERP 7).
--
-- The plugin lets an organization that keeps its books in ERPNext have MGM
-- record its customers and invoices there. This migration adds the plugin's
-- name, off without a row, and what it stores: an organization's connection
-- to its books, what it has chosen ERPNext to do, and the record of each
-- document MGM owes the books. No job, route or view yet: nothing connects
-- to anything, and the postings table stays empty until the job is built.
--
--  1. The plugin name. 'erpnext' joins the three name lists and the list of
--     plugins that are off while an organization has no row for them.
--
--  2. erpnext_connections: one row per organization. The address of the
--     books, the company in them, the API key of the integration user, a
--     version that counts changes, when the connection was last verified and
--     for which version, and the selection: what ERPNext does for the
--     organization (customers off or on, invoices off or draft) and the day
--     posting starts from (the cut-over date).
--
--     The API secret is not in it. It is in erpnext_connection_secrets,
--     encrypted with the deployment's key as the other stored credentials
--     are (fn_ems_encrypt_secret, 20261014090000), with row-level security
--     on, no policy and no grant to any API role: a person who may read the
--     connection cannot read the secret, in any form. A function that
--     decrypts it comes with the code that calls ERPNext, for the service
--     role alone.
--
--  3. erpnext_postings: one row per document MGM owes the books, unique on
--     the organization, the kind and the source, so a source has at most one
--     posting of a kind whatever runs twice. Read by staff of the
--     organization; written by no API role. The job's functions, which come
--     with the job, are its only writers.
--
--  4. Three functions.
--     fn_erpnext_save_connection and fn_erpnext_save_selection are a
--     person's: each decides its caller by auth.uid(), so, like the
--     operations functions, each is granted to authenticated alone. Each
--     checks, in this order, a signed-in caller (erpnext_unauthenticated),
--     access to the organization (erpnext_forbidden), the plugin
--     (erpnext_disabled) and then its arguments. Refusals raise with the
--     code as DETAIL.
--     fn_erpnext_connection_verified records the result of testing a
--     connection. Its caller is the test route, after its composer has
--     authorized the person, on the service role, since testing decrypts the
--     secret; it is granted to service_role alone and takes the person as
--     _actor, as fn_tenant_access_grant does.
--
-- Rules a later migration must keep, or revisit here:
--   * A connection that has posted keeps its books (RFC #494 § 14 amendment
--     6): once any posting of the organization names a document in the
--     books, the address and the company cannot change. Other books are a
--     new connection, which needs the postings table to tell connections
--     apart first.
--   * A change to the address, the company, the key or the secret makes the
--     connection unverified, and turning a feature on needs a verified
--     connection. An unverified connection keeps its selection, so the
--     selection alone does not say a connection may be used: the job takes
--     no organization whose verified_version differs from its version, and
--     posts nothing for it until a connection test passes again.
--   * The address and the company stay fixed while a document is in flight
--     (amendment 6). The in-use check above sees only postings whose
--     remote_name is recorded, and a run that has created a document in the
--     books but not yet recorded its name, or was cut off before recording
--     it, leaves none. So the job's write of a posting's remote name locks
--     the connection row first (FOR SHARE), and the repair (RFC § 5.3) reads
--     a document back only against the connection_version its attempt
--     recorded, and marks the posting blocked when the version has moved.
--   * Any save that passes a secret makes the connection unverified, the
--     same secret included. The setup action leaves the secret out of its
--     body unless the person typed a new one, or a second send of the same
--     save unverifies the connection and the action cannot be repeat-safe.
--   * Invoices have two modes here, off and draft. Posting (submitting what
--     was drafted) arrives with its own migration, which also decides the
--     rule of amendment 1: invoices may post only together with receipts, or
--     with the accountant's agreement to a manual receipt entry.
--   * The address is held here to a shape only (https, a host, no
--     credentials, at most 2,048 characters). Whether it may be called is
--     decided by the validator the OpenEMS address uses
--     (src/lib/openems/backend-url.ts), on the exact string handed to fetch
--     (amendment 9); the database does not repeat it.
--   * No table here is granted to mgm_agent or has a tenant policy, and none
--     joins the supabase_realtime publication.

-- ── 1. The plugin name, off without a row ───────────────────────────────
--
-- The CHECKs and fn_mgm_set_plugin_enabled of 20261209110000 (their latest
-- definition) with 'erpnext' added; fn_mgm_set_plugin_enabled keeps its
-- body, its access check (user_can_access_org, so a tenant cannot switch it)
-- and its grants. src/lib/plugins/__tests__/default-off-plugins.test.ts
-- reads the newest migration's lists and fails while they and the catalog
-- differ.

ALTER TABLE public.mgm_plugins
  DROP CONSTRAINT IF EXISTS mgm_plugins_name_known;
ALTER TABLE public.mgm_plugins
  ADD CONSTRAINT mgm_plugins_name_known CHECK (
    plugin_name IN (
      'organization-directory',
      'community-management',
      'metering',
      'billing',
      'payments',
      'pesapal',
      'tenant-app',
      'operations',
      'assistant',
      'notifying',
      'monitoring',
      'erpnext'
    )
  );

ALTER TABLE public.mgm_plugin_audit_log
  DROP CONSTRAINT IF EXISTS mgm_plugin_audit_log_plugin_known;
ALTER TABLE public.mgm_plugin_audit_log
  ADD CONSTRAINT mgm_plugin_audit_log_plugin_known CHECK (
    plugin_name IN (
      'organization-directory',
      'community-management',
      'metering',
      'billing',
      'payments',
      'pesapal',
      'tenant-app',
      'operations',
      'assistant',
      'notifying',
      'monitoring',
      'erpnext'
    )
  );

CREATE OR REPLACE FUNCTION public.fn_mgm_set_plugin_enabled(
  _org_id UUID,
  _plugin_name TEXT,
  _plugin_version TEXT,
  _enabled BOOLEAN
)
RETURNS mgm_plugins
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_previous BOOLEAN;
  v_row mgm_plugins%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'Not authorized to change plugins for this organization'
      USING ERRCODE = '42501';
  END IF;

  IF _plugin_name NOT IN ('organization-directory', 'community-management', 'metering', 'billing', 'payments', 'pesapal', 'tenant-app', 'operations', 'assistant', 'notifying', 'monitoring', 'erpnext') THEN
    RAISE EXCEPTION 'Unknown plugin: %', _plugin_name
      USING ERRCODE = 'P0001';
  END IF;

  IF _plugin_version IS NULL OR btrim(_plugin_version) = '' THEN
    RAISE EXCEPTION 'Plugin version is required'
      USING ERRCODE = 'P0001';
  END IF;

  IF _plugin_name = 'organization-directory' AND NOT _enabled THEN
    RAISE EXCEPTION 'organization-directory cannot be disabled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT enabled INTO v_previous
  FROM mgm_plugins
  WHERE org_id = _org_id
    AND plugin_name = _plugin_name;

  INSERT INTO mgm_plugins (org_id, plugin_name, version, enabled)
  VALUES (_org_id, _plugin_name, btrim(_plugin_version), _enabled)
  ON CONFLICT (org_id, plugin_name)
  DO UPDATE SET
    version = EXCLUDED.version,
    enabled = EXCLUDED.enabled,
    updated_at = now()
  RETURNING * INTO v_row;

  INSERT INTO mgm_plugin_audit_log (
    org_id,
    plugin_name,
    action,
    previous_enabled,
    new_enabled,
    actor_user_id
  )
  VALUES (
    _org_id,
    _plugin_name,
    CASE WHEN _enabled THEN 'enabled' ELSE 'disabled' END,
    v_previous,
    _enabled,
    auth.uid()
  );

  RETURN v_row;
END;
$$;

-- The SECURITY DEFINER convention (CLAUDE.md), as in 20261209110000.
REVOKE EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;

-- The function of 20261209110000 with 'erpnext' added to the NOT IN list:
-- turning the plugin on lets MGM send an organization's customers and sales
-- to another system, so a missing row must not do that for every
-- organization (RFC #494 § 12 decision 1). The names in that list must be
-- exactly the catalog's plugins with `defaultEnabled: false` in
-- src/lib/plugins/bundled.ts, today tenant-app, operations, assistant,
-- notifying, monitoring and erpnext. The newest migration that re-issues
-- this function wins, so a later one that adds a default-off plugin must
-- carry these six names too. It still answers any signed-in caller about any
-- organization, with no access check, as 20261118140000 § 2 sets out; CREATE
-- OR REPLACE keeps the EXECUTE 20261126160000 gives mgm_agent.

CREATE OR REPLACE FUNCTION public.mgm_plugin_enabled_for_org(_org_id UUID, _plugin_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (
      SELECT enabled
      FROM mgm_plugins
      WHERE org_id = _org_id
        AND plugin_name = _plugin_name
    ),
    _plugin_name NOT IN ('tenant-app', 'operations', 'assistant', 'notifying', 'monitoring', 'erpnext')
  );
$$;

REVOKE EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) TO authenticated, service_role;

COMMENT ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) IS
  'Whether a plugin is on for an organization; a missing row answers the plugin''s default (tenant-app, operations, assistant, notifying, monitoring and erpnext off, every other plugin on). Answers any signed-in caller about any organization id, with no access check: tenant-only accounts, which hold no organization access, are among its callers (composeTenantApp asks it with a tenant''s own token). It discloses only that organization''s plugin on/off state, for an id the caller already has, and is not an access check. If an access check is added, let a tenant through for their own unit''s organization first, or every tenant is refused.';

-- ── 2. The connection ───────────────────────────────────────────────────

CREATE TABLE public.erpnext_connections (
  org_id UUID PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  base_url TEXT NOT NULL,
  company TEXT NOT NULL,
  api_key TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  verified_at TIMESTAMPTZ NULL,
  verified_version INTEGER NULL,
  customers_mode TEXT NOT NULL DEFAULT 'off',
  invoices_mode TEXT NOT NULL DEFAULT 'off',
  cutover_date DATE NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT erpnext_connections_base_url_shape CHECK (
    char_length(base_url) <= 2048
    AND base_url ~ '^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?(/[^[:space:]?#]*)?$'
  ),
  CONSTRAINT erpnext_connections_company_shape CHECK (company = btrim(company) AND char_length(company) BETWEEN 1 AND 140),
  CONSTRAINT erpnext_connections_api_key_shape CHECK (api_key ~ '^[A-Za-z0-9_-]{1,200}$'),
  CONSTRAINT erpnext_connections_version_positive CHECK (version >= 1),
  CONSTRAINT erpnext_connections_verified_together CHECK ((verified_at IS NULL) = (verified_version IS NULL)),
  CONSTRAINT erpnext_connections_verified_version_known CHECK (verified_version IS NULL OR verified_version <= version),
  CONSTRAINT erpnext_connections_customers_mode_known CHECK (customers_mode IN ('off', 'on')),
  CONSTRAINT erpnext_connections_invoices_mode_known CHECK (invoices_mode IN ('off', 'draft')),
  -- What a selection needs (RFC #494 § 3.1), held on the row as well as in
  -- fn_erpnext_save_selection, so no later write can leave a selection its
  -- needs do not meet.
  CONSTRAINT erpnext_connections_invoices_need_customers CHECK (invoices_mode = 'off' OR customers_mode = 'on'),
  CONSTRAINT erpnext_connections_invoices_need_cutover CHECK (invoices_mode = 'off' OR cutover_date IS NOT NULL),
  CONSTRAINT erpnext_connections_updated_after_created CHECK (updated_at >= created_at)
);

COMMENT ON TABLE public.erpnext_connections IS
  'An organization''s connection to its books in ERPNext and what it has chosen ERPNext to do. Read by staff of the organization; written only by fn_erpnext_save_connection, fn_erpnext_save_selection and fn_erpnext_connection_verified. The API secret is in erpnext_connection_secrets.';

CREATE TABLE public.erpnext_connection_secrets (
  org_id UUID PRIMARY KEY REFERENCES public.erpnext_connections(org_id) ON DELETE CASCADE,
  secret_encrypted BYTEA NOT NULL
);

COMMENT ON TABLE public.erpnext_connection_secrets IS
  'The API secret of an organization''s ERPNext integration user, encrypted with the deployment''s key. Row-level security on, no policy, no grant to any API role.';

-- ── 3. The postings ─────────────────────────────────────────────────────

CREATE TABLE public.erpnext_postings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  source_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TIMESTAMPTZ NULL,
  lease_expires_at TIMESTAMPTZ NULL,
  last_error_code TEXT NULL,
  remote_doctype TEXT NULL,
  remote_name TEXT NULL,
  posted_total NUMERIC NULL,
  posted_at TIMESTAMPTZ NULL,
  connection_version INTEGER NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT erpnext_postings_source_once UNIQUE (org_id, kind, source_id),
  CONSTRAINT erpnext_postings_kind_known CHECK (kind IN ('customer', 'sales_invoice')),
  CONSTRAINT erpnext_postings_status_known CHECK (status IN ('pending', 'drafted', 'posted', 'failed', 'blocked')),
  CONSTRAINT erpnext_postings_attempt_count_bounded CHECK (attempt_count BETWEEN 0 AND 1000),
  -- A closed code of MGM's own, never the books' text (RFC #494 § 6.2).
  CONSTRAINT erpnext_postings_last_error_code_shape CHECK (last_error_code IS NULL OR last_error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  CONSTRAINT erpnext_postings_remote_together CHECK ((remote_doctype IS NULL) = (remote_name IS NULL)),
  CONSTRAINT erpnext_postings_remote_doctype_known CHECK (remote_doctype IS NULL OR remote_doctype IN ('Customer', 'Sales Invoice')),
  CONSTRAINT erpnext_postings_remote_name_shape CHECK (remote_name IS NULL OR char_length(remote_name) BETWEEN 1 AND 140),
  CONSTRAINT erpnext_postings_updated_after_created CHECK (updated_at >= created_at)
);

COMMENT ON TABLE public.erpnext_postings IS
  'One row per document MGM owes an organization''s books in ERPNext: a customer for a tenant, a sales invoice for a bill. Read by staff of the organization; written by no API role, only by the posting job''s functions.';

-- The job takes what is due, oldest first.
CREATE INDEX erpnext_postings_due_idx
  ON public.erpnext_postings (org_id, next_retry_at)
  WHERE status IN ('pending', 'drafted');

-- ── Row-level security and privileges ───────────────────────────────────
--
-- One FOR SELECT policy each on the connection and the postings, for staff
-- of the organization; none on the secrets. No API role writes any of the
-- three: INSERT, UPDATE, DELETE and TRUNCATE are revoked from authenticated
-- and service_role, as on the operations tables, so "written only by these
-- functions" is a privilege and not a line in each function. A later GRANT
-- ... ON ALL TABLES must revoke them again in the same migration
-- (erpnext_records.test.ts pins the privileges).

ALTER TABLE public.erpnext_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erpnext_connection_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erpnext_postings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff can read their organization's ERPNext connection"
  ON public.erpnext_connections FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

CREATE POLICY "Staff can read their organization's ERPNext postings"
  ON public.erpnext_postings FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

REVOKE ALL ON public.erpnext_connections FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.erpnext_connection_secrets FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.erpnext_postings FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.erpnext_connections TO authenticated, service_role;
GRANT SELECT ON public.erpnext_postings TO authenticated, service_role;

-- ── 4. The functions ────────────────────────────────────────────────────

-- The checks every person-facing function here makes first, in this order.
-- SECURITY INVOKER and executable by no API role: it runs inside the definer
-- functions below, as their owner, with the caller's auth.uid().
CREATE FUNCTION public.fn_erpnext_require_staff(_org_id UUID)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'erpnext_unauthenticated: sign in first'
      USING ERRCODE = '42501', DETAIL = 'erpnext_unauthenticated';
  END IF;
  IF _org_id IS NULL OR NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'erpnext_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'erpnext_forbidden';
  END IF;
  IF NOT mgm_plugin_enabled_for_org(_org_id, 'erpnext') THEN
    RAISE EXCEPTION 'erpnext_disabled: the ERPNext plugin is off for this organization'
      USING ERRCODE = '55000', DETAIL = 'erpnext_disabled';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_erpnext_require_staff(UUID) FROM PUBLIC, anon, authenticated, service_role;

-- Saves the organization's connection. _api_secret NULL keeps the stored
-- secret, which is allowed only while the address is unchanged: a secret
-- entered for one address is never sent to another (the rule the OpenEMS
-- credentials keep, 20261110142706).
--
-- Refusals after the three common checks, each with its code as DETAIL:
--   erpnext_invalid_base_url   22023  not an https address of the held shape
--   erpnext_invalid_company    22023  empty, padded or over 140 characters
--   erpnext_invalid_api_key    22023  empty or not a key's characters
--   erpnext_invalid_api_secret 22023  empty or not a secret's characters (the
--                                     key's: a pasted space is refused here,
--                                     not at the connection test)
--   erpnext_secret_required    22023  no secret given and none to keep
--   erpnext_connection_in_use  23514  the address or company would change
--                                     after something was posted
CREATE FUNCTION public.fn_erpnext_save_connection(
  _org_id UUID,
  _base_url TEXT,
  _company TEXT,
  _api_key TEXT,
  _api_secret TEXT DEFAULT NULL
)
RETURNS public.erpnext_connections
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_base_url TEXT := btrim(COALESCE(_base_url, ''));
  v_company  TEXT := btrim(COALESCE(_company, ''));
  v_api_key  TEXT := btrim(COALESCE(_api_key, ''));
  v_old      public.erpnext_connections%ROWTYPE;
  v_row      public.erpnext_connections%ROWTYPE;
  v_found    BOOLEAN;
  v_changed  BOOLEAN;
BEGIN
  PERFORM fn_erpnext_require_staff(_org_id);

  -- A trailing slash is not part of the address.
  v_base_url := regexp_replace(v_base_url, '/+$', '');
  IF char_length(v_base_url) > 2048
     OR v_base_url !~ '^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?(/[^[:space:]?#]*)?$' THEN
    RAISE EXCEPTION 'erpnext_invalid_base_url: the address must be an https address with no credentials, query or fragment'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_base_url';
  END IF;
  IF char_length(v_company) NOT BETWEEN 1 AND 140 THEN
    RAISE EXCEPTION 'erpnext_invalid_company: the company is 1 to 140 characters'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_company';
  END IF;
  IF v_api_key !~ '^[A-Za-z0-9_-]{1,200}$' THEN
    RAISE EXCEPTION 'erpnext_invalid_api_key: the API key is 1 to 200 letters, digits, hyphens or underscores'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_api_key';
  END IF;
  IF _api_secret IS NOT NULL AND _api_secret !~ '^[A-Za-z0-9_-]{1,200}$' THEN
    RAISE EXCEPTION 'erpnext_invalid_api_secret: the API secret is 1 to 200 letters, digits, hyphens or underscores'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_api_secret';
  END IF;

  SELECT * INTO v_old FROM erpnext_connections WHERE org_id = _org_id FOR UPDATE;
  v_found := FOUND;

  IF _api_secret IS NULL AND (NOT v_found OR v_old.base_url IS DISTINCT FROM v_base_url) THEN
    RAISE EXCEPTION 'erpnext_secret_required: enter the API secret for this address'
      USING ERRCODE = '22023', DETAIL = 'erpnext_secret_required';
  END IF;

  IF v_found
     AND (v_old.base_url IS DISTINCT FROM v_base_url OR v_old.company IS DISTINCT FROM v_company)
     AND EXISTS (SELECT 1 FROM erpnext_postings p WHERE p.org_id = _org_id AND p.remote_name IS NOT NULL)
  THEN
    RAISE EXCEPTION 'erpnext_connection_in_use: documents were posted through this connection, so its address and company cannot change'
      USING ERRCODE = '23514', DETAIL = 'erpnext_connection_in_use';
  END IF;

  v_changed := NOT v_found
    OR v_old.base_url IS DISTINCT FROM v_base_url
    OR v_old.company IS DISTINCT FROM v_company
    OR v_old.api_key IS DISTINCT FROM v_api_key
    OR _api_secret IS NOT NULL;

  IF NOT v_found THEN
    INSERT INTO erpnext_connections (org_id, base_url, company, api_key, updated_by)
    VALUES (_org_id, v_base_url, v_company, v_api_key, auth.uid())
    RETURNING * INTO v_row;
  ELSIF v_changed THEN
    UPDATE erpnext_connections
    SET base_url = v_base_url,
        company = v_company,
        api_key = v_api_key,
        version = version + 1,
        verified_at = NULL,
        verified_version = NULL,
        updated_at = now(),
        updated_by = auth.uid()
    WHERE org_id = _org_id
    RETURNING * INTO v_row;
  ELSE
    -- The same connection again: nothing changes, so a repeated save
    -- leaves it verified.
    v_row := v_old;
  END IF;

  IF _api_secret IS NOT NULL THEN
    INSERT INTO erpnext_connection_secrets (org_id, secret_encrypted)
    VALUES (_org_id, fn_ems_encrypt_secret(_api_secret))
    ON CONFLICT (org_id) DO UPDATE SET secret_encrypted = EXCLUDED.secret_encrypted;
  END IF;

  RETURN v_row;
END;
$$;

-- Decides its caller by auth.uid(), which the service role does not carry,
-- so it is granted to authenticated alone (CLAUDE.md, "Migration conventions
-- — SECURITY DEFINER grants").
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_save_connection(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_erpnext_save_connection(UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- Saves what ERPNext does for the organization.
--
-- Refusals after the three common checks, each with its code as DETAIL:
--   erpnext_invalid_selection       22023  a mode that is not one of its list
--   erpnext_not_connected           55000  no connection is saved
--   erpnext_not_verified            55000  a feature is asked for and the
--                                          connection, as it stands, has not
--                                          passed its test
--   erpnext_invoices_need_customers 22023  invoices without customers
--   erpnext_cutover_required        22023  invoices without a cut-over date
CREATE FUNCTION public.fn_erpnext_save_selection(
  _org_id UUID,
  _customers_mode TEXT,
  _invoices_mode TEXT,
  _cutover_date DATE DEFAULT NULL
)
RETURNS public.erpnext_connections
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old public.erpnext_connections%ROWTYPE;
  v_row public.erpnext_connections%ROWTYPE;
BEGIN
  PERFORM fn_erpnext_require_staff(_org_id);

  IF _customers_mode IS NULL OR _customers_mode NOT IN ('off', 'on')
     OR _invoices_mode IS NULL OR _invoices_mode NOT IN ('off', 'draft') THEN
    RAISE EXCEPTION 'erpnext_invalid_selection: customers are off or on, invoices off or draft'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_selection';
  END IF;

  SELECT * INTO v_old FROM erpnext_connections WHERE org_id = _org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_not_connected: save the connection first'
      USING ERRCODE = '55000', DETAIL = 'erpnext_not_connected';
  END IF;

  -- Turning everything off needs nothing; turning anything on needs the
  -- connection, as it stands now, to have passed its test.
  IF (_customers_mode <> 'off' OR _invoices_mode <> 'off')
     AND v_old.verified_version IS DISTINCT FROM v_old.version THEN
    RAISE EXCEPTION 'erpnext_not_verified: test the connection first'
      USING ERRCODE = '55000', DETAIL = 'erpnext_not_verified';
  END IF;
  IF _invoices_mode <> 'off' AND _customers_mode <> 'on' THEN
    RAISE EXCEPTION 'erpnext_invoices_need_customers: invoices need customers on'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invoices_need_customers';
  END IF;
  IF _invoices_mode <> 'off' AND _cutover_date IS NULL THEN
    RAISE EXCEPTION 'erpnext_cutover_required: invoices need the day posting starts from'
      USING ERRCODE = '22023', DETAIL = 'erpnext_cutover_required';
  END IF;

  IF v_old.customers_mode = _customers_mode
     AND v_old.invoices_mode = _invoices_mode
     AND v_old.cutover_date IS NOT DISTINCT FROM _cutover_date THEN
    RETURN v_old;
  END IF;

  UPDATE erpnext_connections
  SET customers_mode = _customers_mode,
      invoices_mode = _invoices_mode,
      cutover_date = _cutover_date,
      updated_at = now(),
      updated_by = auth.uid()
  WHERE org_id = _org_id
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

-- Granted to authenticated alone, for the reason above.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_save_selection(UUID, TEXT, TEXT, DATE) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_erpnext_save_selection(UUID, TEXT, TEXT, DATE) TO authenticated;

-- Records the result of testing a connection: _ok marks the version tested
-- as verified, and anything else leaves the connection unverified. The test
-- names the version it read, so a connection changed while it was being
-- tested is not marked (erpnext_connection_changed).
--
-- Its caller is the test route, on the service role, after the route's
-- composer authorized the person (authorizeOrganization): testing decrypts
-- the secret, which no signed-in role may do. So it is granted to
-- service_role alone and takes the person as _actor, checked against the
-- organization as user_can_access_org would check them, since the service
-- role carries no auth.uid(). If that helper's meaning ever changes, change
-- this check with it.
CREATE FUNCTION public.fn_erpnext_connection_verified(
  _org_id UUID,
  _version INTEGER,
  _ok BOOLEAN,
  _actor UUID
)
RETURNS public.erpnext_connections
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.erpnext_connections%ROWTYPE;
BEGIN
  IF _actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM user_roles ur
    WHERE ur.user_id = _actor
      AND (ur.role = 'super_admin'
           OR (ur.role = 'org_manager' AND ur.scope_type = 'org' AND ur.scope_id = _org_id))
  ) THEN
    RAISE EXCEPTION 'erpnext_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'erpnext_forbidden';
  END IF;
  IF NOT mgm_plugin_enabled_for_org(_org_id, 'erpnext') THEN
    RAISE EXCEPTION 'erpnext_disabled: the ERPNext plugin is off for this organization'
      USING ERRCODE = '55000', DETAIL = 'erpnext_disabled';
  END IF;

  SELECT * INTO v_row FROM erpnext_connections WHERE org_id = _org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_not_connected: save the connection first'
      USING ERRCODE = '55000', DETAIL = 'erpnext_not_connected';
  END IF;
  IF v_row.version IS DISTINCT FROM _version THEN
    RAISE EXCEPTION 'erpnext_connection_changed: the connection changed while it was being tested'
      USING ERRCODE = '55000', DETAIL = 'erpnext_connection_changed';
  END IF;

  UPDATE erpnext_connections
  SET verified_at = CASE WHEN COALESCE(_ok, false) THEN now() ELSE NULL END,
      verified_version = CASE WHEN COALESCE(_ok, false) THEN version ELSE NULL END,
      updated_at = now()
  WHERE org_id = _org_id
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_erpnext_connection_verified(UUID, INTEGER, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_erpnext_connection_verified(UUID, INTEGER, BOOLEAN, UUID) TO service_role;
