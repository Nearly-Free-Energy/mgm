-- A bill stores its own parts (RFC #494 § 10 items 2 and 3).
--
-- Until now a bill stored its tier lines and its total, and nothing between
-- them. Each reader worked the rest out again: the PDF and the CSV export
-- took the service charge from the tariff and derived net and tax backwards
-- from the total with a rate kept in the community's invoice settings
-- (invoice_config.tax.rate_pct), a second copy of the rate the total had
-- been calculated with (rate_schedules.tax_rate). The two agreed only while
-- someone kept them equal.
--
-- Four columns on billing_line_items, written by a trigger from the bill
-- itself and the tariff its period is pinned to:
--
--   service_charge_amount  the pinned tariff's service charge, rounded as
--                          calculateTieredCost rounds it
--                          (src/lib/billing/calculations.ts)
--   net_amount             the sum of the tier lines plus the service charge
--   tax_amount             the total less the net
--   tax_rate               the pinned tariff's tax rate, a fraction
--
-- So on every bill the lines and the service charge add up to the net, and
-- the net and the tax add up to the total, by construction. For a bill the
-- application calculated, tax_amount is also round(net_amount * tax_rate),
-- since that is how its total was made; a reader that needs that to hold (a
-- posting to an organization's books) checks it and refuses a bill for which
-- it does not, such as a fixture or an imported total.
--
-- A bill whose period is pinned to no tariff has none of the four: nothing
-- says what its total was made of. Its documents fall back to the old
-- derivation.
--
-- The parts are frozen when the bill is written. A tariff a period is pinned
-- to cannot be edited (trg_guard_referenced_tariff, 20260928151756), and a
-- period's pin cannot change once it has a bill; if either stops holding,
-- the stored parts are still what the bill was made with, which is the
-- point of storing them.

ALTER TABLE billing_line_items
  ADD COLUMN service_charge_amount NUMERIC NULL,
  ADD COLUMN net_amount NUMERIC NULL,
  ADD COLUMN tax_amount NUMERIC NULL,
  ADD COLUMN tax_rate NUMERIC NULL;

COMMENT ON COLUMN billing_line_items.service_charge_amount IS
  'The service charge in this bill, from the tariff its period is pinned to. Written by trg_billing_line_item_parts; NULL when the period is pinned to no tariff.';
COMMENT ON COLUMN billing_line_items.net_amount IS
  'The sum of tier_breakdown''s amounts plus service_charge_amount. Written by trg_billing_line_item_parts.';
COMMENT ON COLUMN billing_line_items.tax_amount IS
  'total_amount less net_amount. Written by trg_billing_line_item_parts.';
COMMENT ON COLUMN billing_line_items.tax_rate IS
  'The tax rate of the tariff the bill was calculated with, a fraction from 0 to 1. Written by trg_billing_line_item_parts.';

ALTER TABLE billing_line_items
  ADD CONSTRAINT billing_line_items_parts_together
  CHECK (
    (service_charge_amount IS NULL AND net_amount IS NULL AND tax_amount IS NULL AND tax_rate IS NULL)
    OR (service_charge_amount IS NOT NULL AND net_amount IS NOT NULL AND tax_amount IS NOT NULL AND tax_rate IS NOT NULL
        AND net_amount + tax_amount = total_amount)
  );

-- The trigger lists the four columns in its UPDATE OF filter beside the
-- three they are made from, so a statement that names one of them is
-- recomputed too: nobody writes a part directly, whatever their role, and
-- there is no exemption to keep track of.
--
-- SECURITY DEFINER so the period and its tariff are read whatever the
-- caller's policies: a bill's parts must not depend on who wrote it.
CREATE FUNCTION fn_billing_line_item_parts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_service NUMERIC;
  v_rate    NUMERIC;
  v_lines   NUMERIC;
BEGIN
  SELECT ROUND(COALESCE(rs.service_charge, 0), 0), COALESCE(rs.tax_rate, 0)
  INTO v_service, v_rate
  FROM billing_periods bp
  JOIN rate_schedules rs ON rs.id = bp.rate_schedule_id
  WHERE bp.id = NEW.billing_period_id;

  IF NOT FOUND OR NEW.total_amount IS NULL THEN
    NEW.service_charge_amount := NULL;
    NEW.net_amount := NULL;
    NEW.tax_amount := NULL;
    NEW.tax_rate := NULL;
    RETURN NEW;
  END IF;

  SELECT COALESCE(SUM((line->>'amount')::numeric), 0)
  INTO v_lines
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(NEW.tier_breakdown) = 'array' THEN NEW.tier_breakdown ELSE '[]'::jsonb END
  ) AS line;

  NEW.service_charge_amount := v_service;
  NEW.net_amount := v_lines + v_service;
  NEW.tax_amount := NEW.total_amount - NEW.net_amount;
  NEW.tax_rate := v_rate;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION fn_billing_line_item_parts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fn_billing_line_item_parts() TO service_role;

CREATE TRIGGER trg_billing_line_item_parts
  BEFORE INSERT OR UPDATE OF
    billing_period_id, total_amount, tier_breakdown,
    service_charge_amount, net_amount, tax_amount, tax_rate
  ON billing_line_items
  FOR EACH ROW
  EXECUTE FUNCTION fn_billing_line_item_parts();

-- A period that already holds bills can be pinned to its tariff later: the
-- database owner reconciles a period older than the pin (20260929070611).
-- Its bills get their parts then: they had none, since nothing
-- said what tariff they were made with.
CREATE FUNCTION fn_billing_period_pin_sets_parts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE billing_line_items SET net_amount = NULL WHERE billing_period_id = NEW.id;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION fn_billing_period_pin_sets_parts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fn_billing_period_pin_sets_parts() TO service_role;

CREATE TRIGGER trg_billing_period_pin_sets_parts
  AFTER UPDATE OF rate_schedule_id ON billing_periods
  FOR EACH ROW
  WHEN (NEW.rate_schedule_id IS DISTINCT FROM OLD.rate_schedule_id)
  EXECUTE FUNCTION fn_billing_period_pin_sets_parts();

-- Existing bills get their parts the same way: naming a part fires the
-- trigger, which works each row's out. No other trigger on the table
-- watches these columns.
UPDATE billing_line_items SET net_amount = NULL;
