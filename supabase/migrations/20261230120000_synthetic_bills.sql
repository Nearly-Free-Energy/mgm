-- Bills built from synthetic readings carry a marker, and only a synthetic
-- payment provider can collect for them (#506, ADR-005, follow-up of #66).
--
-- The `synthetic` metering provider (src/lib/metering/fixture/plugin.ts)
-- generates billing readings for the demonstration meters, which sit on an
-- edge whose openems_edge_id starts with 'SYNTHETIC-EDGE-'. Until now the
-- only thing between such a bill and a real checkout was the demonstration
-- community's empty payment override, which an operator can change. This
-- migration makes the rule structural:
--
--   1. billing_line_items.synthetic, true for a bill whose meter is on a
--      'SYNTHETIC-EDGE-' edge. A trigger sets it on every insert and update,
--      whatever the writer sends, so no writer (the bill functions, a direct
--      write under RLS, the service role) can set or clear it. Once true it
--      stays true: deleting the device or the edge sets device_id to NULL,
--      and renaming the edge would not make the readings real.
--      The mark follows the bill's device_id, which its writer chooses. MGM's
--      billing engine writes the meter it read; a person who calls the bill
--      functions or writes the table directly, within their own access, can
--      name no meter, and that bill is not marked.
--   2. A new payment attempt for a synthetic bill is refused unless its
--      merchant account's provider is 'synthetic', and so is moving an
--      attempt to such a bill or to a real provider's account. Every online
--      payment starts with an attempt (fn_payment_reserve_checkout creates
--      it), so no new payment through a real provider can be opened for a
--      synthetic bill. The one exception is an attempt opened before this
--      migration for a bill the backfill below marks: it can still be
--      verified and reconciled (fn_payment_commit_verification,
--      fn_payment_reconcile), because money taken through it must stay
--      accounted for.
--      No synthetic payment provider exists yet:
--      payment_merchant_accounts_provider_known (00065) admits 'pesapal'
--      only, so for now a synthetic bill cannot be paid online at all. A
--      synthetic payment provider adds its name to that constraint and to
--      the provider registry; this guard needs no change for it.
--
-- The Payments capability refuses the same case first, with its own code
-- (payments_synthetic_bill, src/lib/payments/capability.ts), so a tenant
-- sees "pay your operator" instead of a database error; this trigger is the
-- guarantee behind it.
--
-- The marker is by meter, not by reading source: a bill typed in by hand for
-- a demonstration meter is still a demonstration bill. Recording a payment
-- by hand (PATCH .../payment-status, fn_apply_payment_event) is a person
-- recording money they received, not a payment provider, and is left as it
-- is.
--
-- The mark stops payment providers only. The ERPNext job reads issued bills
-- by organization and closed period, so it drafts a marked bill like any other.
--
-- The prefix is SYNTHETIC_EDGE_ID_PREFIX in src/lib/metering/fixture-provider.ts.
-- If it changes there, change it here in a new migration.

-- ═════════════════════════════════════════════════════════════════════════════
-- 1. The marker
-- ═════════════════════════════════════════════════════════════════════════════

ALTER TABLE billing_line_items
  ADD COLUMN synthetic BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN billing_line_items.synthetic IS
  'True when the bill''s meter is on a SYNTHETIC-EDGE- edge, so its readings are generated (ADR-005). Set by trg_billing_line_item_mark_synthetic only; once true it stays true. Only a synthetic payment provider can collect for such a bill (trg_payment_attempt_synthetic_guard).';

-- SECURITY DEFINER so the device and edge lookups see them whatever the
-- caller's RLS: a writer that cannot read the edge must not get an unmarked
-- bill. A trigger function is called by no role, so none may execute it.
CREATE OR REPLACE FUNCTION fn_billing_line_item_mark_synthetic()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.synthetic := (TG_OP = 'UPDATE' AND OLD.synthetic)
    OR EXISTS (
      SELECT 1
      FROM devices d
      JOIN edges e ON e.id = d.edge_id
      WHERE d.id = NEW.device_id
        AND starts_with(e.openems_edge_id, 'SYNTHETIC-EDGE-')
    );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION fn_billing_line_item_mark_synthetic() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_billing_line_item_mark_synthetic
  BEFORE INSERT OR UPDATE ON billing_line_items
  FOR EACH ROW
  EXECUTE FUNCTION fn_billing_line_item_mark_synthetic();

-- Bills already generated from synthetic readings (a demonstration
-- installation that ran supabase/scripts/load-synthetic-demo.sql). The
-- trigger above works the value out; the SET only makes the row update.
-- Only bills on synthetic meters are touched, so no production bill is.
UPDATE billing_line_items b
SET synthetic = true
FROM devices d
JOIN edges e ON e.id = d.edge_id
WHERE b.device_id = d.id
  AND starts_with(e.openems_edge_id, 'SYNTHETIC-EDGE-')
  AND NOT b.synthetic;

-- ═════════════════════════════════════════════════════════════════════════════
-- 2. Only a synthetic payment provider collects for a synthetic bill
-- ═════════════════════════════════════════════════════════════════════════════
--
-- An attempt with no merchant account is refused too: only an account whose
-- provider is 'synthetic' may collect. The token synthetic_bill leads the
-- message, as billing_period_closed does in the bill guards, so the
-- application can tell this refusal apart.

CREATE OR REPLACE FUNCTION fn_payment_attempt_synthetic_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (
       SELECT 1 FROM billing_line_items b
       WHERE b.id = NEW.line_item_id AND b.synthetic
     )
     AND NOT EXISTS (
       SELECT 1 FROM payment_merchant_accounts p
       WHERE p.id = NEW.merchant_account_id AND p.provider = 'synthetic'
     )
  THEN
    RAISE EXCEPTION 'synthetic_bill: only a synthetic payment provider can collect for a bill built from synthetic readings'
      USING ERRCODE = 'P0001',
            HINT = 'Bills from synthetic readings are for demonstration; no real payment provider may open a payment for them (ADR-005).';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION fn_payment_attempt_synthetic_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_payment_attempt_synthetic_guard
  BEFORE INSERT OR UPDATE OF line_item_id, merchant_account_id ON payment_attempts
  FOR EACH ROW
  EXECUTE FUNCTION fn_payment_attempt_synthetic_guard();
