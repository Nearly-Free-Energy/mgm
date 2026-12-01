-- What a tenant's own assistant reads to find its units (RFC #259 § 5, #302;
-- ADR-008 decision 7, ADR-007 decisions 5 and 10): mgm_agent, the role an
-- agent client's token runs as (20261126160000), may run fn_tenant_home,
-- which the GUI host's units (src/lib/gui/host/server/units.ts) call with the
-- caller's client, so the agent listing (GET /api/gui/agent/places) can name
-- a tenant's own units, by tenant id, where the tenant app and the assistant
-- are both on.
--
--  1. fn_tenant_home is re-issued from 20261118100100 (its only definition)
--     with one condition added: when the caller's role is mgm_agent, it
--     answers only for a unit whose organization has both the assistant and
--     the tenant app on (mgm_plugin_enabled_for_org, as its owner). So an
--     agent token reads nothing of an organization that has not turned the
--     assistant on, whatever route or direct database API call reads it,
--     as 20261129100000 set for this role, and nothing of a unit whose
--     tenant app is off. Every other caller gets the answer it got before:
--     its columns, its access check (user_can_access_tenant, so a caller
--     holding no tenant row for the unit, a staff member included, gets no
--     row) and its grants are unchanged.
--
--     The role is read from the 'role' setting, which PostgREST's SET ROLE
--     sets and a SECURITY DEFINER function leaves as it was (current_user
--     inside it is the owner). If agent tokens stop running as mgm_agent
--     through SET ROLE, revisit this condition, or it stops applying.
--  2. mgm_agent gets EXECUTE on it. The role already reads the caller's own
--     role rows (user_roles, 20261126160000), which the host's units start
--     from, and runs mgm_plugin_enabled_for_org, which the host's gates ask.
--
-- No table, column or policy is granted or added here, and no tenant view is
-- marked: the reads the tenant views' loaders make with the caller's client
-- come with the pull request that first serves a tenant view to an agent
-- client, with a test that loads it with an agent token (ADR-008 decision 7,
-- CLAUDE.md "The assistant's role").
--
-- Idempotent: CREATE OR REPLACE and GRANT, so a re-run converges on the same
-- state.

-- ── 1. fn_tenant_home ───────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_tenant_home(_tenant_id UUID)
RETURNS TABLE (
  tenant_id UUID,
  display_name TEXT,
  unit_label TEXT,
  microgrid_id UUID,
  microgrid_name TEXT,
  timezone TEXT,
  currency TEXT,
  organization_id UUID
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    t.id,
    t.display_name,
    t.unit_label,
    t.microgrid_id,
    m.name,
    m.timezone,
    m.currency,
    c.org_id
  FROM tenants t
  JOIN microgrids m ON m.id = t.microgrid_id
  JOIN communities c ON c.id = m.community_id
  WHERE t.id = _tenant_id
    AND user_can_access_tenant(_tenant_id)
    AND (
      current_setting('role', true) IS DISTINCT FROM 'mgm_agent'
      OR (
        mgm_plugin_enabled_for_org(c.org_id, 'assistant')
        AND mgm_plugin_enabled_for_org(c.org_id, 'tenant-app')
      )
    );
$$;

REVOKE EXECUTE ON FUNCTION public.fn_tenant_home(UUID) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_tenant_home(UUID) TO authenticated, service_role;

-- ── 2. The assistant's role ─────────────────────────────────────────────

GRANT EXECUTE ON FUNCTION public.fn_tenant_home(UUID) TO mgm_agent;
