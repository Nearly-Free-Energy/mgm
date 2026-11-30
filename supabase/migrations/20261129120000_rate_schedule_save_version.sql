-- One write path for a microgrid's new rate schedule version (#310).
--
-- POST /api/rate-schedules and PUT /api/rate-schedules/[id] are the
-- `billing.create-rate-schedule` and `billing.revise-rate-schedule` actions,
-- which declare repeat "safe" (ADR-006 decision 11): a send whose figures the
-- microgrid's newest version already has stores nothing and answers that
-- version. fn_rate_schedule_save_version makes that hold for two copies sent
-- at the same moment too: it takes a transaction-level advisory lock per
-- microgrid before it reads the newest version, so the second copy waits for
-- the first to commit and then finds the version the first stored.
--
-- SECURITY INVOKER: the read and the insert run as the caller, under the
-- rate_schedules FOR ALL policy (user_can_access_microgrid), as the routes'
-- own queries did. The access check comes before the lock only so that a
-- caller with no access to the microgrid never waits on it.
--
-- "Newest" is `created_at DESC, id DESC`, the order the Rates page loads
-- into TierEditor and the one a new billing period pins
-- (fn_guard_period_tariff, 20260928151756). If that order changes, change it
-- here. The insert stamps created_at with clock_timestamp(), not the
-- column's default now(): now() is the transaction's start, so a copy that
-- waited on the lock and stores different figures would otherwise be stamped
-- before the version it waited for and not be the newest.
--
-- Equal figures: the same tiers (jsonb equality: the same keys with the same
-- values, in the same order of tiers), the same service charge and tax rate,
-- and no service charge description, which the routes never set. A stored
-- tier with a key the body no longer allows is not equal to the tier sent
-- without it, so saving it again stores a clean version.

CREATE OR REPLACE FUNCTION public.fn_rate_schedule_save_version(
  _microgrid_id UUID,
  _tiers JSONB,
  _service_charge NUMERIC,
  _tax_rate NUMERIC
)
RETURNS public.rate_schedules
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_newest rate_schedules%ROWTYPE;
  v_saved rate_schedules%ROWTYPE;
BEGIN
  IF _microgrid_id IS NULL OR _tiers IS NULL OR _service_charge IS NULL OR _tax_rate IS NULL THEN
    RAISE EXCEPTION 'A rate schedule needs a microgrid, tiers, a service charge and a tax rate'
      USING ERRCODE = '22004';
  END IF;
  IF NOT user_can_access_microgrid(_microgrid_id) THEN
    RAISE EXCEPTION 'Not authorized to create a rate schedule for this microgrid'
      USING ERRCODE = '42501';
  END IF;

  -- Hash collisions only serialize unrelated microgrids' saves.
  PERFORM pg_advisory_xact_lock(hashtextextended('mgm.rate_schedule_version:' || _microgrid_id::text, 0));

  SELECT * INTO v_newest
  FROM rate_schedules
  WHERE microgrid_id = _microgrid_id
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF FOUND
     AND v_newest.service_charge_description IS NULL
     AND v_newest.tiers = _tiers
     AND v_newest.service_charge = _service_charge
     AND v_newest.tax_rate = _tax_rate THEN
    RETURN v_newest;
  END IF;

  INSERT INTO rate_schedules (microgrid_id, tiers, service_charge, tax_rate, created_at)
  VALUES (_microgrid_id, _tiers, _service_charge, _tax_rate, clock_timestamp())
  RETURNING * INTO v_saved;
  RETURN v_saved;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_rate_schedule_save_version(UUID, JSONB, NUMERIC, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_rate_schedule_save_version(UUID, JSONB, NUMERIC, NUMERIC) TO authenticated, service_role;
