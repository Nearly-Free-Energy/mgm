-- What a tenant's own assistant reads to load `tenant.home` (RFC #259 § 5,
-- #302; ADR-008 decisions 7 and 8, ADR-007 decisions 6 and 10): mgm_agent,
-- the role an agent client's token runs as (20261126160000), may read the
-- tenant's own meter assignments and devices, and run the functions the
-- home's loader and those tables' policies call with the caller's client.
-- The GUI host serves the view to an agent client only once it is marked
-- and listed (src/lib/gui/assistant-reads.ts), and only to an agent client
-- signed in as that tenant; 20261130100000 gave the role fn_tenant_home,
-- with which the host and the loader read the unit.
--
--  1. Grants by column, covering only what the home's loader selects with
--     the caller's client (src/lib/tenant-app/infrastructure/
--     supabase-repository.ts, which for an agent client reads a meter's
--     component id instead of its name, and usage-source.ts, the month so
--     far), and what the staff policies on those tables read as the caller:
--       - tenant_devices: tenant_id, device_id, role, effective_from,
--         effective_to;
--       - devices: id, edge_id, device_type and openems_component_id, which
--         a meter's label needs (labelled by component id and type, never
--         by name, decided on #302). devices.name and devices.config are
--         never granted;
--       - tenants: id and microgrid_id only, because the staff policy on
--         tenant_devices ("Authorized users can access tenant_devices",
--         00002) names no role and looks up the tenant's microgrid in
--         tenants as the caller, so a read of tenant_devices as mgm_agent
--         fails as a whole without them (agent_role.test.ts checks that
--         every column a policy reads is granted). No tenant's name, unit
--         label, phone or notes: the home gets its own tenant's name and
--         unit label through fn_tenant_home (ADR-008 decision 7), and there
--         is no twin of "Tenants can read their own tenant" (decided on
--         #302, 30 November), so a tenant-only person's assistant reads no
--         tenants row, its own unit's included. A person who is also staff
--         of the unit's organization passes the staff policy on tenants,
--         which names no role, and the RESTRICTIVE policy in section 4, so
--         their assistant reads their own unit's row, but only these two
--         columns, which the person already reaches.
--  2. EXECUTE on the definer functions those reads and policies call:
--     user_can_access_tenant and user_is_tenant_of_device (the twins below
--     and the RESTRICTIVE policies), and fn_tenant_shared_meter_days, which
--     the home's month so far asks which days a meter is shared. Each
--     answers only for the caller's own units, as it does for a browser
--     token. mgm_plugin_enabled_for_org (20261126160000), fn_tenant_home
--     (20261130100000) and user_can_access_microgrid, which the staff
--     policies on devices and tenant_devices call (20261129100000), are the
--     role's already.
--  3. Twins TO mgm_agent of the two tenant policies the home reads,
--     "Tenants can read their own meter assignments" on tenant_devices and
--     "Tenants can read their own devices" on devices (20261118100100),
--     with the same USING. They are FOR SELECT, as the originals are, and
--     the role holds no write.
--  4. RESTRICTIVE read policies TO mgm_agent on tenants and tenant_devices
--     that limit the role to the person's own units (user_can_access_tenant),
--     shipped with the role's first grant on either table (ADR-008 decision
--     8). The staff policies on both tables name no role, so without them a
--     staff member's assistant would read the tenants of every microgrid the
--     person reaches. With them it reads the tenants and tenant_devices
--     rows of the person's own units only, none for a person who rents no
--     unit, which also leaves a staff member's assistant no house-meter
--     links (a person who also rents a unit reads that unit's links, by the
--     granted columns, and no other): metering's
--     site-day view is served to an agent client only once ADR-008 decision
--     8's condition is met, and this migration does not serve it.
--
-- No helper body changes (user_can_access_tenant, user_is_tenant_of_device,
-- user_can_access_microgrid), and no existing policy is edited: sections 3
-- and 4 add four policies that name mgm_agent alone.
--
-- devices gets no RESTRICTIVE policy: the staff policy on it applies to the
-- role and lets a staff member's assistant read the granted columns (id,
-- edge, type, component id) of the devices of the edges it reads, which are
-- only those in organizations where the assistant is on (the RESTRICTIVE
-- policy on edges, 20261129100000), and all four columns are inside ADR-007
-- decision 6 for a staff view. If a column outside it is ever granted on
-- devices, revisit.
--
-- The switch for tenant data holds at MGM's routes, as ADR-008's
-- consequences set out: the GUI host serves the home to an agent client
-- only while the assistant and the tenant app are both on for the unit's
-- organization, while an agent token reads through the database API what
-- is granted here whatever the plugins' state, which is no more than the
-- tenant's own browser token reads.
--
-- Idempotent: GRANT throughout, DROP POLICY IF EXISTS before each CREATE
-- POLICY, so a re-run converges on the same state.

-- ── 1. Grants by column ─────────────────────────────────────────────────

GRANT SELECT (tenant_id, device_id, role, effective_from, effective_to) ON public.tenant_devices TO mgm_agent;
GRANT SELECT (id, edge_id, device_type, openems_component_id) ON public.devices TO mgm_agent;
GRANT SELECT (id, microgrid_id) ON public.tenants TO mgm_agent;

-- ── 2. The functions they call ──────────────────────────────────────────

GRANT EXECUTE ON FUNCTION public.user_can_access_tenant(UUID) TO mgm_agent;
GRANT EXECUTE ON FUNCTION public.user_is_tenant_of_device(UUID) TO mgm_agent;
GRANT EXECUTE ON FUNCTION public.fn_tenant_shared_meter_days(UUID, DATE, DATE) TO mgm_agent;

-- ── 3. Twins of the tenant policies the home reads ──────────────────────

DROP POLICY IF EXISTS "Agent tokens read their tenant's own meter assignments" ON public.tenant_devices;
CREATE POLICY "Agent tokens read their tenant's own meter assignments"
  ON public.tenant_devices
  FOR SELECT
  TO mgm_agent
  USING (user_can_access_tenant(tenant_id));

DROP POLICY IF EXISTS "Agent tokens read their tenant's own devices" ON public.devices;
CREATE POLICY "Agent tokens read their tenant's own devices"
  ON public.devices
  FOR SELECT
  TO mgm_agent
  USING (user_is_tenant_of_device(id));

-- ── 4. Only the person's own units ──────────────────────────────────────

DROP POLICY IF EXISTS "Agent tokens read only the caller's own units" ON public.tenants;
CREATE POLICY "Agent tokens read only the caller's own units"
  ON public.tenants
  AS RESTRICTIVE
  FOR SELECT
  TO mgm_agent
  USING (user_can_access_tenant(id));

DROP POLICY IF EXISTS "Agent tokens read only the caller's own meter assignments" ON public.tenant_devices;
CREATE POLICY "Agent tokens read only the caller's own meter assignments"
  ON public.tenant_devices
  AS RESTRICTIVE
  FOR SELECT
  TO mgm_agent
  USING (user_can_access_tenant(tenant_id));
