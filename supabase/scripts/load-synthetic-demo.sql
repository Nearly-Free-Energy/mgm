-- supabase/scripts/load-synthetic-demo.sql
-- Synthetic billing demonstration dataset (OSS 14, ADR-005). OPERATOR ACTION
-- ONLY: nothing runs it automatically.
--
-- Creates, inside ONE existing organization you name:
--   * a community "Synthetic Demo Community" and its microgrid
--     "Synthetic Demo Microgrid" (Africa/Kampala),
--   * one edge, SYNTHETIC-EDGE-DEMO-001,
--   * 8 consumption meters SYNTHETIC-METER-001..008 on it,
--   * 8 tenants "Synthetic Tenant 001..008", each with its meter as
--     primary consumption meter from 2026-01-01,
--   * a payment override with no merchant account for the community, so
--     checkout for its bills is refused even if a merchant account is added
--     to the organization later.
-- The rows restate src/lib/metering/fixture/demo-dataset.ts;
-- src/lib/metering/fixture/__tests__/demo-dataset.test.ts fails when the two
-- differ.
--
-- No readings are stored. With MGM_METERING_FIXTURES on, the fixture metering
-- provider generates each meter's billing reading when a bill is generated
-- (src/lib/metering/fixture/demo-readings.ts). Meters 006 to 008 carry missing
-- data by design (docs/setup.md § "Synthetic billing demonstration"). It
-- writes no tariff, billing period or bill.
--
-- Refuses, before writing anything:
--   * without -v org_id and -v confirm=load-synthetic-demo,
--   * an organization that does not exist,
--   * an organization that already holds a SYNTHETIC-EDGE-DEMO- edge (the
--     dataset is loaded once per organization; renaming it does not get past
--     this),
--   * an organization with a live (non-sandbox, enabled) merchant account,
--     because bills from generated readings must never reach a real checkout,
--   * an organization whose ERPNext connection records customers or invoices,
--     because the synthetic tenants and their bills would be written to real
--     books. A connection that is not verified is refused too: it keeps its
--     selection, and records again once a connection test passes.
--
-- Every name and identifier is invented; no real customer, meter or site.
--
-- Run (needs psql 10 or later for \if):
--   psql "<database URL>" -v ON_ERROR_STOP=1 \
--     -v org_id=<organization uuid> -v confirm=load-synthetic-demo \
--     -f supabase/scripts/load-synthetic-demo.sql
--
-- To remove it, delete the community "Synthetic Demo Community". That
-- cascades to its microgrid, edge, meters, tenants and meter links, and also
-- deletes the community's billing periods, bills and payment records and
-- anything else added to it.

\set ON_ERROR_STOP on

-- A missing variable is an error with a non-zero exit, not a silent quit.
\if :{?org_id}
\else
  DO $$ BEGIN RAISE EXCEPTION 'Refusing to load: pass -v org_id=<organization uuid>'; END $$;
\endif
\if :{?confirm}
\else
  DO $$ BEGIN RAISE EXCEPTION 'Refusing to load: pass -v confirm=load-synthetic-demo'; END $$;
\endif

BEGIN;

SELECT set_config('mgm.demo_org', :'org_id', true) AS _org,
       set_config('mgm.demo_confirm', :'confirm', true) AS _confirm \gset

DO $$
DECLARE
  v_org UUID;
  v_community UUID;
  v_microgrid UUID;
  v_edge UUID;
  v_device UUID;
  v_tenant UUID;
  v_n TEXT;
BEGIN
  IF current_setting('mgm.demo_confirm') <> 'load-synthetic-demo' THEN
    RAISE EXCEPTION 'Refusing to load: confirm must be load-synthetic-demo';
  END IF;
  v_org := current_setting('mgm.demo_org')::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = v_org) THEN
    RAISE EXCEPTION 'Refusing to load: organization % does not exist', v_org;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.edges e
    JOIN public.microgrids m ON m.id = e.microgrid_id
    JOIN public.communities c ON c.id = m.community_id
    WHERE c.org_id = v_org AND e.openems_edge_id LIKE 'SYNTHETIC-EDGE-DEMO-%'
  ) THEN
    RAISE EXCEPTION 'Refusing to load: synthetic demonstration data is already loaded for this organization';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.payment_merchant_accounts
    WHERE org_id = v_org AND NOT disabled AND NOT sandbox
  ) THEN
    RAISE EXCEPTION 'Refusing to load: organization % has a live merchant account; load the demonstration into an organization without one', v_org;
  END IF;
  -- Whatever verified_version says, and with the plugin off too: both can
  -- change later without anyone choosing the modes again.
  IF EXISTS (
    SELECT 1 FROM public.erpnext_connections
    WHERE org_id = v_org AND (customers_mode <> 'off' OR invoices_mode <> 'off')
  ) THEN
    RAISE EXCEPTION 'Refusing to load: organization % records customers or invoices in ERPNext; load the demonstration into an organization that does not', v_org;
  END IF;

  INSERT INTO public.communities (org_id, name)
  VALUES (v_org, 'Synthetic Demo Community') RETURNING id INTO v_community;

  -- A row with no merchant account means "this community does not use the
  -- organization default", and checkout refuses it (00065).
  INSERT INTO public.community_payment_overrides (org_id, community_id, merchant_account_id)
  VALUES (v_org, v_community, NULL);

  INSERT INTO public.microgrids (community_id, name, currency, timezone)
  VALUES (v_community, 'Synthetic Demo Microgrid', 'UGX', 'Africa/Kampala')
  RETURNING id INTO v_microgrid;

  -- The reserved SYNTHETIC-EDGE- prefix is what selects the fixture provider.
  INSERT INTO public.edges (microgrid_id, name, openems_edge_id, role)
  VALUES (v_microgrid, 'Synthetic demo edge', 'SYNTHETIC-EDGE-DEMO-001', 'metering')
  RETURNING id INTO v_edge;

  FOR i IN 1..8 LOOP
    v_n := lpad(i::text, 3, '0');

    INSERT INTO public.devices (edge_id, name, device_type, openems_component_id)
    VALUES (v_edge, 'Synthetic meter ' || v_n, 'consumption_meter', 'SYNTHETIC-METER-' || v_n)
    RETURNING id INTO v_device;

    -- primary_phone is NOT NULL; this number belongs to no country.
    INSERT INTO public.tenants (microgrid_id, display_name, unit_label, primary_phone)
    VALUES (v_microgrid, 'Synthetic Tenant ' || v_n, 'SYN-' || v_n, '+000000000000')
    RETURNING id INTO v_tenant;

    -- Effective from before the demonstration month, so the assignment
    -- covers it (the column otherwise defaults to today).
    INSERT INTO public.tenant_devices (tenant_id, device_id, role, effective_from)
    VALUES (v_tenant, v_device, 'primary_consumption_meter', DATE '2026-01-01');
  END LOOP;

  RAISE NOTICE 'OK: synthetic demonstration microgrid % loaded for organization %', v_microgrid, v_org;
END
$$;

COMMIT;
