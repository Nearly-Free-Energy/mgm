-- fn_tenant_billed_month: a tenant's own billed kWh for a closed calendar
-- month (#239, option 1).
--
-- The tenant app's month total adds up per-day figures and leaves out days
-- the gateway did not report, so for a month with gaps it reads lower than
-- the bill, which is the difference between the meter's register at the
-- start and the end of the period. Once a month is billed and closed, the
-- tenant app shows the billed kWh as the month's total instead, noting that
-- it comes from the meter readings; the calendar keeps its per-day figures.
--
-- Tenants hold no policy on billing_periods or billing_line_items (RFC
-- mgm#197 left bills to a later slice), so this SECURITY DEFINER function
-- answers only that one figure, for the caller's own unit:
--
--   1. The caller must hold a tenant row for the unit
--      (user_can_access_tenant, which excludes staff on purpose), and the
--      tenant app must be on for the unit's organization; anyone else is
--      refused with 42501, as fn_tenant_shared_meter_days refuses them.
--   2. While billing is off for the organization it answers no row, so the
--      tenant app shows the summed total, as it does for a month not billed.
--   3. It answers only a closed period of the unit's microgrid that covers
--      exactly the calendar month (start_date the 1st, end_date, which is
--      inclusive, the month's last day), and only a bill whose kWh came from
--      the gateway's readings (reading_source 'edge'): a manual bill's
--      figure was entered by hand, so "from the meter readings" would not be
--      true of it. A period that does not match a calendar month answers
--      nothing, and the tenant app keeps the summed total.
--   4. It returns the bill's usage_kwh and the period's time zone, so the
--      tenant app can check the period's days are its own, and nothing else
--      of the bill: no amount, tier, invoice number, payment state or id.
--      A tenant can call it directly through the database API, so every
--      column it returns is the tenant's to read: a new column is a
--      disclosure to the tenant.
--
-- It is granted to authenticated alone, not to mgm_agent, so an agent
-- client (the tenant's own assistant) cannot call it: ADR-007 decision 7
-- keeps billing data out of what an assistant reads, and the tenant usage
-- month is a view the tenant's own assistant may read (src/lib/gui/
-- assistant-reads.ts). The tenant app does not ask it for an agent client
-- either (src/lib/tenant-app/compose.ts). If it is ever granted to
-- mgm_agent, revisit both. The service role carries no auth.uid(), so
-- user_can_access_tenant refuses it; it is not granted to service_role.

CREATE OR REPLACE FUNCTION public.fn_tenant_billed_month(_tenant_id UUID, _month DATE)
RETURNS TABLE (usage_kwh NUMERIC, timezone TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_microgrid UUID;
  v_org UUID;
BEGIN
  IF _tenant_id IS NULL OR _month IS NULL OR NOT isfinite(_month)
     OR _month <> date_trunc('month', _month)::date THEN
    RAISE EXCEPTION 'A unit and the first day of a month are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT t.microgrid_id, c.org_id
  INTO v_microgrid, v_org
  FROM tenants t
  JOIN microgrids m ON m.id = t.microgrid_id
  JOIN communities c ON c.id = m.community_id
  WHERE t.id = _tenant_id;

  IF v_microgrid IS NULL
     OR auth.uid() IS NULL
     OR NOT user_can_access_tenant(_tenant_id)
     OR NOT mgm_plugin_enabled_for_org(v_org, 'tenant-app') THEN
    RAISE EXCEPTION 'You do not have access to this unit.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(v_org, 'billing') THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT li.usage_kwh, p.timezone
  FROM billing_line_items li
  JOIN billing_periods p ON p.id = li.billing_period_id
  WHERE li.tenant_id = _tenant_id
    AND p.microgrid_id = v_microgrid
    AND p.status = 'closed'
    AND p.start_date = _month
    AND p.end_date = (_month + INTERVAL '1 month' - INTERVAL '1 day')::date
    AND li.reading_source = 'edge'
    AND li.usage_kwh IS NOT NULL;
END;
$$;

-- Granted to authenticated alone: the function decides its caller by
-- auth.uid(), which the service role does not carry, and mgm_agent is left
-- out on purpose (above).
REVOKE EXECUTE ON FUNCTION public.fn_tenant_billed_month(UUID, DATE) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_tenant_billed_month(UUID, DATE) TO authenticated;
