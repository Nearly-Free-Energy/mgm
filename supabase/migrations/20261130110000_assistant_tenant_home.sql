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
--         their assistant reads their own unit's row while the assistant and
--         the tenant app are on for its organization, but only these two
--         columns, which the person already reaches.
--  2. EXECUTE on the definer functions those reads and policies call:
--     user_can_access_tenant and user_is_tenant_of_device (the twins below
--     and the RESTRICTIVE policies), and fn_tenant_shared_meter_days, which
--     the home's month so far asks which days a meter is shared. Each
--     answers only for the caller's own units, as it does for a browser
--     token, and section 6 keeps fn_tenant_shared_meter_days to units whose
--     organization has the assistant on for this role. Section 5 adds
--     agent_can_read_device and grants it. mgm_plugin_enabled_for_org
--     (20261126160000), fn_tenant_home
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
--     and to units whose organization has both the assistant and the tenant
--     app on, shipped with the role's first grant on either table (ADR-008
--     decision 8). The unit's organization comes from fn_tenant_home
--     (20261130100000), which resolves it as its owner: the role reads no
--     microgrid a tenant-only person rents in, so a join to microgrids as
--     the caller would find nothing. The staff policies on both tables name no role, so without them a
--     staff member's assistant would read the tenants of every microgrid the
--     person reaches. With them it reads the tenants and tenant_devices
--     rows of the person's own units only, none for a person who rents no
--     unit, which also leaves a staff member's assistant no house-meter
--     links (a person who also rents a unit reads that unit's links, by the
--     granted columns, and no other): metering's site-day view is served to
--     an agent client only once ADR-008 decision 8's condition is met, and
--     this migration does not serve it.
--  5. A RESTRICTIVE read policy TO mgm_agent on devices, calling
--     agent_can_read_device, a definer function added here for it: the
--     role's twin on devices and the staff policy on devices are ORed, and
--     the twin asks nothing of the plugins, so without it a tenant's
--     assistant would read its own meters whatever the plugins' state, and
--     a staff member who also rents a unit would read that unit's meters in
--     an organization where the assistant is off, and a super admin's
--     assistant would read every device (below). A device's organization is
--     resolved through its edge, which a tenant-only person's role cannot
--     read, so the policy cannot be written over the tables alone. The
--     function answers true only for a device whose organization has the
--     assistant on, and which the caller either reaches as staff
--     (user_can_access_microgrid on the edge's microgrid) or rents, where the
--     device's organization has the tenant app on and the caller holds a
--     tenant row for a unit linked to it whose organization has both on.
--     It answers a boolean, and only about a device the caller reaches, so
--     its direct call through the database API discloses nothing the
--     caller's own reads do not. Its EXECUTE goes to mgm_agent alone: no
--     other role's policy calls it.
--
--     The staff policy on devices ("Authorized users can access devices",
--     00002) does not keep a staff member's assistant to the organizations
--     where the assistant is on by itself. It reads the edge's microgrid
--     with a subquery as the caller, under the RESTRICTIVE policy on edges
--     (20261129100000), so for an edge where the assistant is off the
--     subquery finds nothing and it calls user_can_access_microgrid(NULL).
--     That is false for an organization manager, and true for a super
--     admin, since user_can_access_org answers is_super_admin() whatever the
--     id: before this policy, a super admin's agent token read the granted
--     columns of every device, the assistant's switch aside.
--     agent_role.test.ts checks that it now reads none where the assistant
--     is off.
--  6. fn_tenant_shared_meter_days is re-issued from 20261120090000 (its
--     only definition) with one condition added, the one fn_tenant_home
--     has (20261130100000): when the caller's role is mgm_agent, it refuses
--     (42501, the same refusal as every other, so the answer still says
--     neither which ids are units nor the plugins' state) a unit whose
--     organization has the assistant off. Its own check already refuses a
--     unit whose organization has the tenant app off, for every caller.
--     Without it, the grant in section 2 let an agent token read, with the
--     assistant off, the device ids and shared spans of its own unit's
--     meters. Every other caller is answered as before: its body, columns,
--     bounds, grants and comment are otherwise unchanged. The role is read
--     from the 'role' setting, as fn_tenant_home reads it; if agent tokens
--     stop running as mgm_agent through PostgREST's SET ROLE, revisit both.
--
-- No helper body changes (user_can_access_tenant, user_is_tenant_of_device,
-- user_can_access_microgrid, fn_tenant_home), and no existing policy is
-- edited: sections 3, 4 and 5 add five policies that name mgm_agent alone.
-- Section 6 changes fn_tenant_shared_meter_days for mgm_agent only.
--
-- The switch for tenant data holds in the database as well as at MGM's
-- routes: the GUI host serves the home to an agent client only while the
-- assistant and the tenant app are both on for the unit's organization,
-- and an agent token reads through the database API no tenants,
-- tenant_devices or devices row of a unit where they are not, no devices
-- row of an organization where the assistant is off (sections 4 and 5),
-- nothing of the unit through fn_tenant_home (20261130100000), and no
-- shared days through fn_tenant_shared_meter_days (section 6). What it reads while
-- they are on is no more than the tenant's own browser token reads. The
-- device columns granted here are all inside ADR-007 decision 6 for a staff
-- view; if a column outside it is ever granted on devices, revisit.
--
-- Idempotent: GRANT, REVOKE and CREATE OR REPLACE throughout, DROP POLICY IF
-- EXISTS before each CREATE POLICY, so a re-run converges on the same state.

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
  USING (
    user_can_access_tenant(id)
    AND EXISTS (
      SELECT 1
        FROM fn_tenant_home(tenants.id) h
       WHERE mgm_plugin_enabled_for_org(h.organization_id, 'assistant')
         AND mgm_plugin_enabled_for_org(h.organization_id, 'tenant-app')
    )
  );

DROP POLICY IF EXISTS "Agent tokens read only the caller's own meter assignments" ON public.tenant_devices;
CREATE POLICY "Agent tokens read only the caller's own meter assignments"
  ON public.tenant_devices
  AS RESTRICTIVE
  FOR SELECT
  TO mgm_agent
  USING (
    user_can_access_tenant(tenant_id)
    AND EXISTS (
      SELECT 1
        FROM fn_tenant_home(tenant_devices.tenant_id) h
       WHERE mgm_plugin_enabled_for_org(h.organization_id, 'assistant')
         AND mgm_plugin_enabled_for_org(h.organization_id, 'tenant-app')
    )
  );

-- ── 5. Only devices where the assistant is on ───────────────────────────

CREATE OR REPLACE FUNCTION public.agent_can_read_device(_device_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM devices d
      JOIN edges e ON e.id = d.edge_id
      JOIN microgrids m ON m.id = e.microgrid_id
      JOIN communities c ON c.id = m.community_id
     WHERE d.id = _device_id
       AND mgm_plugin_enabled_for_org(c.org_id, 'assistant')
       AND (
         user_can_access_microgrid(e.microgrid_id)
         OR (
           mgm_plugin_enabled_for_org(c.org_id, 'tenant-app')
           AND EXISTS (
             SELECT 1
               FROM tenant_devices td
               JOIN tenants t ON t.id = td.tenant_id
               JOIN microgrids tm ON tm.id = t.microgrid_id
               JOIN communities tc ON tc.id = tm.community_id
              WHERE td.device_id = d.id
                AND user_can_access_tenant(td.tenant_id)
                AND mgm_plugin_enabled_for_org(tc.org_id, 'assistant')
                AND mgm_plugin_enabled_for_org(tc.org_id, 'tenant-app')
           )
         )
       )
  );
$$;

-- Called only by the policy below, which names mgm_agent alone, so no other
-- role is granted it. If another role's policy comes to call it, grant that
-- role here in a new migration.
REVOKE EXECUTE ON FUNCTION public.agent_can_read_device(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.agent_can_read_device(UUID) TO mgm_agent;

COMMENT ON FUNCTION public.agent_can_read_device(UUID) IS
  '#302, 20261130110000. True iff the device''s organization has the assistant on and the caller either reaches the device''s microgrid as staff (user_can_access_microgrid) or holds a tenant row for a unit linked to the device (whatever its effective dates, as user_is_tenant_of_device) whose organization has the assistant and the tenant app on, while the device''s organization has the tenant app on too. The RESTRICTIVE read policy TO mgm_agent on devices calls it, so an agent token reads no device where the assistant is off, nor a rented device where the tenant app is off. Not an access check for any other role; do not call it from a policy that applies to authenticated.';

DROP POLICY IF EXISTS "Agent tokens read only devices where the assistant is on" ON public.devices;
CREATE POLICY "Agent tokens read only devices where the assistant is on"
  ON public.devices
  AS RESTRICTIVE
  FOR SELECT
  TO mgm_agent
  USING (agent_can_read_device(id));

-- ── 6. fn_tenant_shared_meter_days, for this role, only where the assistant is on ──

CREATE OR REPLACE FUNCTION public.fn_tenant_shared_meter_days(
  _tenant_id UUID,
  _from_date DATE,
  _to_date DATE
)
RETURNS TABLE (device_id UUID, effective_from DATE, effective_to DATE)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_microgrid UUID;
  v_org UUID;
  v_to DATE;
BEGIN
  IF _tenant_id IS NULL OR _from_date IS NULL OR _to_date IS NULL
     OR NOT isfinite(_from_date) OR NOT isfinite(_to_date)
     OR _from_date >= _to_date THEN
    RAISE EXCEPTION 'A unit and a finite date range that is not empty are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT t.microgrid_id, c.org_id
  INTO v_microgrid, v_org
  FROM tenants t
  JOIN microgrids m ON m.id = t.microgrid_id
  JOIN communities c ON c.id = m.community_id
  WHERE t.id = _tenant_id;

  IF v_microgrid IS NULL
     OR NOT user_can_access_tenant(_tenant_id)
     OR NOT mgm_plugin_enabled_for_org(v_org, 'tenant-app')
     OR NOT (
       current_setting('role', true) IS DISTINCT FROM 'mgm_agent'
       OR mgm_plugin_enabled_for_org(v_org, 'assistant')
     ) THEN
    RAISE EXCEPTION 'You do not have access to this unit.'
      USING ERRCODE = '42501';
  END IF;

  v_to := LEAST(_to_date, (now() AT TIME ZONE 'UTC')::date + 2);
  IF _from_date >= v_to THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH own AS (
    -- The unit's own primary consumption-meter links, cut to the range.
    SELECT td.device_id,
           daterange(td.effective_from, td.effective_to, '[)')
             * daterange(_from_date, v_to, '[)') AS days
    FROM tenant_devices td
    JOIN devices d ON d.id = td.device_id
    WHERE td.tenant_id = _tenant_id
      AND td.role = 'primary_consumption_meter'
      AND d.device_type = 'consumption_meter'
      AND daterange(td.effective_from, td.effective_to, '[)')
            && daterange(_from_date, v_to, '[)')
  ),
  shared AS (
    -- Every other unit's primary links of the same devices, on any
    -- microgrid, cut to the unit's own days.
    SELECT o.device_id,
           o.days * daterange(other.effective_from, other.effective_to, '[)') AS days
    FROM own o
    JOIN tenant_devices other ON other.device_id = o.device_id
    WHERE other.role = 'primary_consumption_meter'
      AND other.tenant_id <> _tenant_id
      AND daterange(other.effective_from, other.effective_to, '[)') && o.days
  )
  SELECT s.device_id, lower(span.days), upper(span.days)
  FROM (
    SELECT shared.device_id, range_agg(shared.days) AS spans
    FROM shared
    GROUP BY shared.device_id
  ) s
  CROSS JOIN LATERAL unnest(s.spans) AS span(days)
  ORDER BY 1, 2;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_tenant_shared_meter_days(UUID, DATE, DATE) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_tenant_shared_meter_days(UUID, DATE, DATE) TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_tenant_shared_meter_days(UUID, DATE, DATE) IS
  'The days of [_from_date, _to_date), ending at UTC''s date + 2 at the latest, on which a primary consumption meter of the caller''s own unit is also the primary of another unit, on any microgrid (D12 on mgm#217, mgm#228): device id and merged half-open date spans, never which unit or how many. It answers for the unit''s links in the range, including days before the caller was given access, since those links are already the caller''s to read. Callable by the tenant directly through PostgREST, so every row is the tenant''s to read; a new column, a wider range or a count is a disclosure. Refuses (42501) anyone user_can_access_tenant does not answer for, the service role included, any unit whose organization has the tenant-app plugin off, and, for an agent token (the role setting is mgm_agent, 20261130110000), any unit whose organization has the assistant off. Its role and device type are USAGE_METER_ROLE and USAGE_DEVICE_TYPE in src/lib/tenant-app/types.ts; if those change, change this function in a new migration.';
