-- The assistant plugin (RFC #259 D1, #301; ADR-007 decision 5): the switch
-- every step of an assistant's client asks, off for every organization until
-- a row turns it on, and what that client reads to list a person's places.
--
--  1. 'assistant' joins the plugin names: the CHECKs on mgm_plugins and
--     mgm_plugin_audit_log, and fn_mgm_set_plugin_enabled, re-issued in full
--     from 20261125120000 (their latest definition) with the name added.
--     fn_mgm_set_plugin_enabled keeps its body, its access check
--     (user_can_access_org, so a tenant cannot switch it) and its grants.
--  2. mgm_plugin_enabled_for_org: assistant is off for an organization until
--     a row turns it on, as tenant-app and operations are. Sending an
--     organization's data to a model provider is that organization's choice
--     (ADR-007 decision 5). Every other plugin keeps its answer.
--  3. mgm_agent, the role an agent client's token runs as (20261126160000),
--     reads the ids and names of the communities, microgrids and edges the
--     person reaches in the organizations where the assistant plugin is on,
--     with the column that links each to its parent. The GUI host's agent
--     listing (GET /api/gui/agent/places) reads them with the agent's own
--     client. Place names are inside ADR-007 decision 6, and ADR-008
--     decision 7 grants them; every other column of these tables stays
--     closed (the microgrid's address, coordinates and connection settings,
--     the edge's OpenEMS id and role). The three tables' policies name no
--     role, so they apply to the role as they apply to the person:
--     communities through user_can_access_org(org_id), microgrids through
--     user_can_access_community(community_id) (00057) and edges through
--     user_can_access_microgrid(microgrid_id). The role already runs
--     user_can_access_org; it gains EXECUTE on the other two, which answer
--     only for the caller. A RESTRICTIVE policy TO mgm_agent on each table
--     adds the assistant plugin's answer for the row's organization
--     (mgm_plugin_enabled_for_org, which the role already runs), reached
--     through the row's community for a microgrid and through its microgrid
--     and community for an edge, so an agent token reads no place of an
--     organization that has not turned the assistant on (ADR-007 decision
--     5), whatever route or direct database API call reads it, and a policy
--     added later that names no role cannot widen that. Those joins read
--     only the parent columns granted here, under the parents' own policies.
--
-- No helper body changes (user_can_access_org, user_can_access_microgrid,
-- user_can_access_community), and no existing policy is edited; section 3
-- adds three policies that name mgm_agent alone.
--
-- Running release: the release before this one bundles no assistant plugin
-- and never asks about it. Until this file runs, mgm_plugin_enabled_for_org
-- answers TRUE for a name it does not list, so nothing may rely on the
-- assistant being off before it: the release that bundles the plugin ships
-- with this migration, which runs before that release serves a request.
--
-- Idempotent: DROP ... IF EXISTS, CREATE OR REPLACE, DROP POLICY IF EXISTS
-- before each CREATE POLICY, and GRANT throughout, so
-- a re-run converges on the same state.

-- ── 1. The plugin name ──────────────────────────────────────────────────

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
      'assistant'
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
      'assistant'
    )
  );

-- The body of 20261125120000 with 'assistant' added to the list of names.
-- Turning a plugin on or off still needs organization access
-- (user_can_access_org), so a tenant, who has none, cannot switch it, and an
-- agent token cannot run it at all (it is not granted to mgm_agent).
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

  IF _plugin_name NOT IN ('organization-directory', 'community-management', 'metering', 'billing', 'payments', 'pesapal', 'tenant-app', 'operations', 'assistant') THEN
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

-- The SECURITY DEFINER convention (CLAUDE.md), as in 20261125120000.
REVOKE EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;

-- ── 2. assistant is off without a row ───────────────────────────────────
--
-- The function of 20261125120000 with 'assistant' added to the NOT IN list.
-- The names in that list are the plugins that are off by default. They must
-- be exactly the catalog's plugins with `defaultEnabled: false` in
-- src/lib/plugins/bundled.ts, today tenant-app, operations and assistant:
-- Settings → Plugins reads the default there, while the plugin gate, the GUI
-- host and the composers read it here. If a plugin's default changes, change
-- both lists in one commit, in a new migration for this side;
-- src/lib/plugins/__tests__/default-off-plugins.test.ts compares this list
-- with the catalog and fails while they differ. The newest migration that
-- re-issues this function wins, so a later one that adds a default-off
-- plugin must carry these three names too.
--
-- It still answers any signed-in caller about any organization, with no
-- access check, as 20261118140000 § 2 sets out. CREATE OR REPLACE keeps the
-- EXECUTE 20261126160000 gives mgm_agent, which the GUI host's assistant gate
-- needs (it asks with the agent's own client).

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
    _plugin_name NOT IN ('tenant-app', 'operations', 'assistant')
  );
$$;

REVOKE EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) TO authenticated, service_role;

COMMENT ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) IS
  'Whether a plugin is on for an organization; a missing row answers the plugin''s default (tenant-app, operations and assistant off, every other plugin on). Answers any signed-in caller about any organization id, with no access check: tenant-only accounts, which hold no organization access, are among its callers (composeTenantApp asks it with a tenant''s own token). It discloses only that organization''s plugin on/off state, for an id the caller already has, and is not an access check. If an access check is added, let a tenant through for their own unit''s organization first, or every tenant is refused.';

-- ── 3. The places an agent client lists ─────────────────────────────────
--
-- What GET /api/gui/agent/places reads with the agent's client
-- (src/lib/gui/host/server/agent-places.ts): each column below and nothing
-- else. src/lib/supabase/__tests__/agent_role.test.ts pins these grants and
-- reads them with an agent token. If the listing reads another column of
-- these tables, grant it here in a new migration, after deciding it is
-- inside ADR-007 decision 6.

GRANT SELECT (id, name, org_id) ON public.communities TO mgm_agent;
GRANT SELECT (id, name, community_id) ON public.microgrids TO mgm_agent;
GRANT SELECT (id, name, microgrid_id) ON public.edges TO mgm_agent;

-- The policies on microgrids and edges call these as the caller, so a read
-- of either as mgm_agent fails without them. Each answers only for the caller.
GRANT EXECUTE ON FUNCTION public.user_can_access_community(UUID) TO mgm_agent;
GRANT EXECUTE ON FUNCTION public.user_can_access_microgrid(UUID) TO mgm_agent;

-- Only the organizations where the assistant is on. RESTRICTIVE, so it is
-- ANDed with the access policies above rather than ORed; FOR SELECT, since
-- the role holds no write. The microgrid's and edge's parents are read as
-- mgm_agent, under their own policies, this one included.
DROP POLICY IF EXISTS "Agent tokens read only communities where the assistant is on" ON public.communities;
CREATE POLICY "Agent tokens read only communities where the assistant is on"
  ON public.communities
  AS RESTRICTIVE
  FOR SELECT
  TO mgm_agent
  USING (mgm_plugin_enabled_for_org(org_id, 'assistant'));

DROP POLICY IF EXISTS "Agent tokens read only microgrids where the assistant is on" ON public.microgrids;
CREATE POLICY "Agent tokens read only microgrids where the assistant is on"
  ON public.microgrids
  AS RESTRICTIVE
  FOR SELECT
  TO mgm_agent
  USING (
    EXISTS (
      SELECT 1
        FROM public.communities c
       WHERE c.id = microgrids.community_id
         AND mgm_plugin_enabled_for_org(c.org_id, 'assistant')
    )
  );

DROP POLICY IF EXISTS "Agent tokens read only edges where the assistant is on" ON public.edges;
CREATE POLICY "Agent tokens read only edges where the assistant is on"
  ON public.edges
  AS RESTRICTIVE
  FOR SELECT
  TO mgm_agent
  USING (
    EXISTS (
      SELECT 1
        FROM public.microgrids m
        JOIN public.communities c ON c.id = m.community_id
       WHERE m.id = edges.microgrid_id
         AND mgm_plugin_enabled_for_org(c.org_id, 'assistant')
    )
  );
