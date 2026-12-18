-- supabase/scripts/rehearse-synthetic-demo.sql
-- CI and scratch databases only. Checks what load-synthetic-demo.sql wrote
-- into a throwaway organization, then removes it the way docs/setup.md
-- § "Synthetic billing demonstration" says (delete the community) and checks
-- that nothing is left. The Test job's "Synthetic demonstration loader
-- rehearsal" step loads the organization, checks that a second load is
-- refused, and then runs this file from the repository root:
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -v org_id=<throwaway org> \
--     -f supabase/scripts/rehearse-synthetic-demo.sql
--
-- Never run it against a real environment: it deletes the organization it
-- is given. The expected rows restate src/lib/metering/fixture/demo-dataset.ts.

\set ON_ERROR_STOP on

SELECT set_config('mgm.demo_org', :'org_id', false) AS _org \gset

DO $$
DECLARE
  v_org CONSTANT uuid := current_setting('mgm.demo_org')::uuid;
  v_community uuid;
  v_microgrid uuid;
  n integer;
BEGIN
  SELECT count(*) INTO n FROM communities WHERE org_id = v_org;
  IF n <> 1 THEN RAISE EXCEPTION 'expected 1 community, got %', n; END IF;
  SELECT id INTO v_community FROM communities
    WHERE org_id = v_org AND name = 'Synthetic Demo Community';
  IF v_community IS NULL THEN RAISE EXCEPTION 'the demonstration community is missing'; END IF;

  SELECT count(*) INTO n FROM community_payment_overrides
    WHERE community_id = v_community AND merchant_account_id IS NULL;
  IF n <> 1 THEN RAISE EXCEPTION 'expected an override with no merchant account, got %', n; END IF;

  SELECT count(*) INTO n FROM microgrids WHERE community_id = v_community;
  IF n <> 1 THEN RAISE EXCEPTION 'expected 1 microgrid, got %', n; END IF;
  SELECT id INTO v_microgrid FROM microgrids
    WHERE community_id = v_community AND name = 'Synthetic Demo Microgrid' AND timezone = 'Africa/Kampala';
  IF v_microgrid IS NULL THEN RAISE EXCEPTION 'the demonstration microgrid is missing or not in Africa/Kampala'; END IF;

  SELECT count(*) INTO n FROM edges WHERE microgrid_id = v_microgrid;
  IF n <> 1 THEN RAISE EXCEPTION 'expected 1 edge, got %', n; END IF;
  SELECT count(*) INTO n FROM edges
    WHERE microgrid_id = v_microgrid AND openems_edge_id = 'SYNTHETIC-EDGE-DEMO-001';
  IF n <> 1 THEN RAISE EXCEPTION 'the edge is not SYNTHETIC-EDGE-DEMO-001'; END IF;

  SELECT count(*) INTO n FROM devices d JOIN edges e ON e.id = d.edge_id
    WHERE e.microgrid_id = v_microgrid AND d.device_type = 'consumption_meter'
      AND d.openems_component_id IN (SELECT 'SYNTHETIC-METER-' || lpad(i::text, 3, '0') FROM generate_series(1, 8) i);
  IF n <> 8 THEN RAISE EXCEPTION 'expected 8 demonstration meters, got %', n; END IF;

  -- Each tenant's meter is its primary consumption meter for all of September.
  SELECT count(*) INTO n FROM tenant_devices td
    JOIN tenants t ON t.id = td.tenant_id
    JOIN devices d ON d.id = td.device_id
    WHERE t.microgrid_id = v_microgrid AND td.role = 'primary_consumption_meter'
      AND td.effective_from <= DATE '2026-09-01' AND td.effective_to IS NULL
      AND substr(t.display_name, length('Synthetic Tenant ') + 1) = substr(d.openems_component_id, length('SYNTHETIC-METER-') + 1)
      AND t.unit_label = 'SYN-' || substr(d.openems_component_id, length('SYNTHETIC-METER-') + 1);
  IF n <> 8 THEN RAISE EXCEPTION 'expected 8 tenants each linked to its own meter, got %', n; END IF;

  -- The loader writes no tariff, period or bill.
  SELECT count(*) INTO n FROM billing_periods WHERE microgrid_id = v_microgrid;
  IF n <> 0 THEN RAISE EXCEPTION 'the loader wrote % billing periods', n; END IF;

  -- Removal as documented: deleting the community cascades to the rest.
  DELETE FROM communities WHERE id = v_community;
  SELECT count(*) INTO n FROM microgrids WHERE id = v_microgrid;
  IF n <> 0 THEN RAISE EXCEPTION 'deleting the community left its microgrid'; END IF;
  SELECT count(*) INTO n FROM tenants WHERE microgrid_id = v_microgrid;
  IF n <> 0 THEN RAISE EXCEPTION 'deleting the community left % tenants', n; END IF;
  SELECT count(*) INTO n FROM community_payment_overrides WHERE community_id = v_community;
  IF n <> 0 THEN RAISE EXCEPTION 'deleting the community left its payment override'; END IF;

  DELETE FROM organizations WHERE id = v_org;
  RAISE NOTICE 'OK: synthetic demonstration loader rehearsal passed';
END
$$;
