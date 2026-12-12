-- A bill in a closed period does not change (RFC #494 § 10 item 6).
--
-- Closing a period issues its bills (20261212100000): each gets its issue
-- date and its invoice number, and from then on it is a document other
-- systems hold a copy of, such as a posting in an organization's books. A
-- correction to an issued bill is a new document, not an edit.
--
-- Two guards already kept a closed period's bills in place, each with one
-- way through, the audited write of fn_record_line_item_with_audit, which
-- named the bill in the transaction-local setting mgm.audited_bill_write:
--
--   * trg_billing_line_item_closed_period_guard (20261103160000, re-issued
--     by 20261116230000) let that write change a closed bill's amount;
--   * trg_billing_line_item_insert_closed_period_guard (20261120130100) let
--     it add a bill to a closed period.
--
-- No route has used either since the application stopped writing to closed
-- periods, but a signed-in manager could still call the function directly
-- through the database API. This migration takes both ways through away,
-- for every organization, and widens the update guard from the amount to
-- the bill's lines.
--
-- fn_record_line_item_with_audit is not re-issued. It still sets
-- mgm.audited_bill_write around its upsert, which nothing reads any more,
-- and on a closed period its write now meets these guards and is refused
-- with billing_period_closed, the token the application already maps
-- (src/lib/billing/generate.ts). Whoever next re-issues that function can
-- drop the two set_config lines.
--
-- If a bill ever has to be amended after close, it is by issuing a
-- correcting document (a credit note and a new bill), which needs its own
-- design; do not bring the exemption back for it.

-- ═════════════════════════════════════════════════════════════════════════════
-- 1. UPDATE: a closed period's bill keeps its period, tenant, amount and lines
-- ═════════════════════════════════════════════════════════════════════════════
--
-- As before: SECURITY DEFINER so the period lookups see the period whatever
-- the caller's RLS; no role is exempt (a restore loads in replica mode, which
-- fires no trigger); the columns are listed literally in the UPDATE OF
-- filter and each is compared with IS DISTINCT FROM, so a resend of the
-- stored values is accepted.
--
-- New: tier_breakdown, usage_kwh, start_kwh and end_kwh join total_amount,
-- and none of them changes on a closed bill by any path. device_id stays
-- writable: deleting a device or an edge sets it to NULL. The payment
-- columns have their own guard (20261103160000, guard 7), the issue date
-- and number theirs (20261212100000), and the stored parts are worked out by
-- trg_billing_line_item_parts from columns this guard holds still.

CREATE OR REPLACE FUNCTION fn_billing_line_item_closed_period_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_closed BOOLEAN;
  v_new_closed BOOLEAN;
BEGIN
  -- Lock the periods first, so a period being closed concurrently either
  -- commits first (and is seen below) or waits for this write. Id order
  -- keeps two such writes from deadlocking.
  PERFORM 1 FROM billing_periods
  WHERE id IN (OLD.billing_period_id, NEW.billing_period_id)
  ORDER BY id
  FOR SHARE;

  SELECT bp.status = 'closed' INTO v_old_closed
  FROM billing_periods bp WHERE bp.id = OLD.billing_period_id;
  v_old_closed := coalesce(v_old_closed, false);

  IF NEW.billing_period_id IS DISTINCT FROM OLD.billing_period_id THEN
    SELECT bp.status = 'closed' INTO v_new_closed
    FROM billing_periods bp WHERE bp.id = NEW.billing_period_id;
    IF v_old_closed OR coalesce(v_new_closed, false) THEN
      RAISE EXCEPTION 'billing_period_closed: a bill cannot be moved into or out of a closed billing period'
        USING ERRCODE = '23514',
              DETAIL = 'closed',
              HINT = 'Closed periods keep the bills they were closed with.';
    END IF;
  END IF;

  IF v_old_closed AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'billing_period_closed: a bill in a closed billing period keeps its tenant'
      USING ERRCODE = '23514',
            DETAIL = 'closed',
            HINT = 'Closed periods keep the bills they were closed with.';
  END IF;

  IF v_old_closed AND (
       NEW.total_amount IS DISTINCT FROM OLD.total_amount
    OR NEW.tier_breakdown IS DISTINCT FROM OLD.tier_breakdown
    OR NEW.usage_kwh IS DISTINCT FROM OLD.usage_kwh
    OR NEW.start_kwh IS DISTINCT FROM OLD.start_kwh
    OR NEW.end_kwh IS DISTINCT FROM OLD.end_kwh
  ) THEN
    RAISE EXCEPTION 'billing_period_closed: a bill in a closed billing period keeps its amount and its lines'
      USING ERRCODE = '23514',
            DETAIL = 'closed',
            HINT = 'A bill is issued when its period is closed and does not change after that.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION fn_billing_line_item_closed_period_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fn_billing_line_item_closed_period_guard() TO service_role;

DROP TRIGGER IF EXISTS trg_billing_line_item_closed_period_guard ON billing_line_items;
CREATE TRIGGER trg_billing_line_item_closed_period_guard
  BEFORE UPDATE OF
    billing_period_id, tenant_id, total_amount,
    tier_breakdown, usage_kwh, start_kwh, end_kwh
  ON billing_line_items
  FOR EACH ROW
  EXECUTE FUNCTION fn_billing_line_item_closed_period_guard();

-- ═════════════════════════════════════════════════════════════════════════════
-- 2. INSERT: a signed-in caller adds no bill to a closed period
-- ═════════════════════════════════════════════════════════════════════════════
--
-- Re-issued from 20261120130100 without the mgm.audited_bill_write
-- exemption. The role exemption stays, for the structural reason given
-- there: roles other than the API roles act on the database directly
-- (service_role already bypasses row-level security and is how fixtures,
-- imports and restores write rows), so the trigger would add nothing a
-- holder of that key could not undo. The trigger itself is unchanged.

CREATE OR REPLACE FUNCTION fn_billing_line_item_insert_closed_period_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
-- INVOKER, so current_user is the role the statement runs as.
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status billing_period_status;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  SELECT status INTO v_status
  FROM billing_periods
  WHERE id = NEW.billing_period_id
  FOR SHARE;

  IF v_status = 'closed' THEN
    RAISE EXCEPTION 'billing_period_closed: a bill cannot be added to a closed billing period'
      USING ERRCODE = '23514',
            DETAIL = 'closed',
            HINT = 'Closed periods keep the bills they were closed with.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION fn_billing_line_item_insert_closed_period_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fn_billing_line_item_insert_closed_period_guard() TO service_role;
