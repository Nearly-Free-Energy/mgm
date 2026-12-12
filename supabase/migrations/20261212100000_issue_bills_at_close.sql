-- A bill is issued when its period is closed (RFC #494 § 10 items 1 and 5,
-- and the reviewer's amendment 4).
--
-- Before this migration a bill got its invoice number on the first download
-- of its PDF, with the year of the download day, and its issue date was the
-- bill row's created_at. So a closed bill nobody had downloaded had no
-- number, and a document that takes the bill as issued (the CSV export, a
-- posting to an organization's books) had no date of issue to take.
--
-- 1. billing_line_items.issue_date: the day the bill was issued, in its
--    period's time zone.
-- 2. fn_billing_line_item_issue: issues one bill. It sets the issue date if
--    the bill has none and gives the bill its invoice number if it has none,
--    numbered in the year of the issue date, so a number and its date never
--    name different years.
-- 3. fn_close_billing_period, re-issued: closing issues every bill of the
--    period, in the close's own transaction.
--
-- 4. A guard: a bill's issue date and number are written by the function of
--    step 2 and by nothing else a signed-in person can send.
--
-- A bill of an open period is never issued: it can still be regenerated, so
-- a number given to it could end up on a bill that differs from the one that
-- is closed. The PDF route draws such a bill as a draft. It calls the
-- function of step 2 only for a bill of a closed period that has no number:
-- one closed before this migration, or closed while its community had no
-- invoice prefix.

-- ═════════════════════════════════════════════════════════════════════════════
-- 1. issue_date
-- ═════════════════════════════════════════════════════════════════════════════

ALTER TABLE billing_line_items
  ADD COLUMN issue_date DATE NULL;

COMMENT ON COLUMN billing_line_items.issue_date IS
  'The day the bill was issued, in its billing period''s time zone: the day its period was closed, or the day it was first numbered if that came first. NULL while the bill is not issued.';

-- Bills that already count as issued keep the date their documents have
-- shown: the PDF and the CSV export both printed the UTC date of created_at.
-- Those are the bills that have a number and the bills of closed periods.
-- No trigger on billing_line_items watches this column.
UPDATE billing_line_items li
SET issue_date = (li.created_at AT TIME ZONE 'UTC')::date
FROM billing_periods bp
WHERE bp.id = li.billing_period_id
  AND (li.invoice_number IS NOT NULL OR bp.status = 'closed');

-- A numbered bill always has an issue date. fn_billing_line_item_issue
-- (section 2) writes both. A number written any other way, with no date,
-- gets today in the period's time zone: the service role's fixtures and
-- imports, and the restore runbook's step that gives a restored bill the
-- number its source issued after the export
-- (docs/runbooks/backup-and-restore.md, "Invoice numbers issued after the
-- export"), which knows the number and not the day. The trigger runs before
-- the CHECK, so the CHECK states the rule and fails only if the trigger is
-- ever dropped without it.
--
-- SECURITY INVOKER: whoever may write the bill may read its period. A
-- period the caller cannot read leaves the zone at UTC.
CREATE FUNCTION fn_billing_line_item_default_issue_date()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_timezone TEXT;
BEGIN
  IF NEW.invoice_number IS NOT NULL AND NEW.issue_date IS NULL THEN
    SELECT bp.timezone INTO v_timezone
    FROM billing_periods bp
    WHERE bp.id = NEW.billing_period_id;
    NEW.issue_date := (now() AT TIME ZONE COALESCE(v_timezone, 'UTC'))::date;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION fn_billing_line_item_default_issue_date() FROM PUBLIC, anon;

CREATE TRIGGER trg_billing_line_item_default_issue_date
  BEFORE INSERT OR UPDATE OF invoice_number, issue_date ON billing_line_items
  FOR EACH ROW
  EXECUTE FUNCTION fn_billing_line_item_default_issue_date();

ALTER TABLE billing_line_items
  ADD CONSTRAINT billing_line_items_numbered_has_issue_date
  CHECK (invoice_number IS NULL OR issue_date IS NOT NULL);

-- ═════════════════════════════════════════════════════════════════════════════
-- 2. fn_billing_line_item_issue
-- ═════════════════════════════════════════════════════════════════════════════
--
-- SECURITY INVOKER, as fn_next_invoice_number and the close are: the caller's
-- own policies on billing_line_items, billing_periods, microgrids,
-- communities and invoice_counters decide whether the bill is theirs, and a
-- bill they cannot read is "not found".
--
-- It takes no date. The issue date is today in the period's time zone, so a
-- caller cannot backdate a bill, and every bill a close issues gets the same
-- date, since now() is the transaction's start.
--
-- It issues only a bill whose period is closed. The close (section 3) calls
-- it after it has set the status, inside its own transaction.
--
-- Its UPDATE is the one write of issue_date and invoice_number that the
-- guard of section 4 lets a signed-in caller make: it names the bill in the
-- transaction-local setting mgm.billing_issue_writer for the length of that
-- statement, as the audit functions do with mgm.billing_audit_writer.
--
-- _require_number: the PDF route passes true, because a PDF cannot be drawn
-- without a number, and is refused when the community has no invoice prefix.
-- The close passes false: a community with no prefix can still close, and
-- its bills get their issue date now and their number on a later download.
--
-- The number is `{prefix}-{YYYY}-{NNNNN}`, the format formatInvoiceNumber
-- builds in src/lib/invoices/invoice-number.ts and the
-- billing_line_items_invoice_number_format CHECK holds. If that format
-- changes, change all three.
--
-- Errors carry a token at the start of the message and as DETAIL:
--   billing_line_item_not_found  P0002  no such bill, or not the caller's
--   billing_period_open          23514  the bill's period is not closed
--   missing_invoice_prefix       23514  _require_number, and no prefix is set
--   invoice_counter_exhausted    23514  the community issued 99,999 this year

CREATE FUNCTION fn_billing_line_item_issue(
  _line_item_id UUID,
  _require_number BOOLEAN DEFAULT true
)
RETURNS TABLE (invoice_number TEXT, issue_date DATE)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_number       TEXT;
  v_issue_date   DATE;
  v_timezone     TEXT;
  v_status       TEXT;
  v_community_id UUID;
  v_prefix       TEXT;
  v_year         INT;
  v_counter      INT;
BEGIN
  SELECT li.invoice_number, li.issue_date, bp.timezone, bp.status::text, c.id, c.invoice_prefix
  INTO v_number, v_issue_date, v_timezone, v_status, v_community_id, v_prefix
  FROM billing_line_items li
  JOIN billing_periods bp ON bp.id = li.billing_period_id
  JOIN microgrids m ON m.id = bp.microgrid_id
  JOIN communities c ON c.id = m.community_id
  WHERE li.id = _line_item_id
  FOR UPDATE OF li;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'billing_line_item_not_found: the bill does not exist or is not yours to issue'
      USING ERRCODE = 'P0002', DETAIL = 'billing_line_item_not_found';
  END IF;

  IF v_status <> 'closed' THEN
    RAISE EXCEPTION 'billing_period_open: a bill is issued when its billing period is closed'
      USING ERRCODE = '23514', DETAIL = 'billing_period_open';
  END IF;

  IF v_number IS NULL AND v_prefix IS NULL AND _require_number THEN
    RAISE EXCEPTION 'missing_invoice_prefix: the community has no invoice prefix'
      USING ERRCODE = '23514', DETAIL = 'missing_invoice_prefix';
  END IF;

  v_issue_date := COALESCE(v_issue_date, (now() AT TIME ZONE v_timezone)::date);

  IF v_number IS NULL AND v_prefix IS NOT NULL THEN
    v_year := EXTRACT(YEAR FROM v_issue_date)::int;
    v_counter := fn_next_invoice_number(v_community_id, v_year);
    -- lpad truncates a longer value, which would repeat an earlier number.
    IF v_counter > 99999 THEN
      RAISE EXCEPTION 'invoice_counter_exhausted: the community has no invoice numbers left for %', v_year
        USING ERRCODE = '23514', DETAIL = 'invoice_counter_exhausted';
    END IF;
    v_number := v_prefix || '-' || v_year::text || '-' || lpad(v_counter::text, 5, '0');
  END IF;

  PERFORM set_config('mgm.billing_issue_writer', _line_item_id::text, true);
  UPDATE billing_line_items li
  SET invoice_number = v_number,
      issue_date = v_issue_date
  WHERE li.id = _line_item_id
    AND (li.invoice_number IS DISTINCT FROM v_number
         OR li.issue_date IS DISTINCT FROM v_issue_date);
  PERFORM set_config('mgm.billing_issue_writer', '', true);

  invoice_number := v_number;
  issue_date := v_issue_date;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION fn_billing_line_item_issue(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION fn_billing_line_item_issue(UUID, BOOLEAN) TO authenticated, service_role;

-- ═════════════════════════════════════════════════════════════════════════════
-- 3. fn_close_billing_period issues the period's bills
-- ═════════════════════════════════════════════════════════════════════════════
--
-- Re-issued from 20261124160000 with two changes.
--
-- It locks the period's bills FOR UPDATE where it locked them FOR SHARE, in
-- the same id order. It now writes every one of them, and a share lock
-- upgraded later can deadlock with a PDF download waiting for the same row.
--
-- After the status is set, every bill of the period is issued, oldest first,
-- so a period's numbers follow the order its bills were made in. The whole
-- function is one transaction, so a close that fails issues nothing and uses
-- no number. The digest covers totals, not numbers, so issuing does not
-- change what was reviewed. The audit row gains the issue date and how many
-- bills hold a number after the close.
--
-- Everything else is as before: the two set_config lines around the status
-- change (trg_billing_period_transitions_by_close) and the two around the
-- audit insert (trg_billing_audit_log_written_by_functions) stay.

CREATE OR REPLACE FUNCTION fn_close_billing_period(
  _period_id UUID,
  _digest TEXT,
  _acknowledged TEXT[]
)
RETURNS SETOF billing_periods
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_period     billing_periods%ROWTYPE;
  v_review     JSONB;
  v_missing    TEXT[];
  v_rows       INTEGER;
  v_bill       RECORD;
  v_issued     RECORD;
  v_issue_date DATE;
  v_numbered   INTEGER := 0;
BEGIN
  SELECT * INTO v_period
  FROM billing_periods
  WHERE id = _period_id
    AND user_can_access_microgrid(microgrid_id)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'billing_period_not_found: the billing period does not exist or is not yours to close'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_period.status = 'closed' THEN
    RAISE EXCEPTION 'billing_period_closed: the billing period is already closed'
      USING ERRCODE = '23514', DETAIL = 'closed';
  END IF;

  PERFORM 1
  FROM billing_line_items li
  WHERE li.billing_period_id = _period_id
  ORDER BY li.id
  FOR UPDATE;

  v_review := fn_billing_period_close_review(_period_id);

  IF jsonb_array_length(v_review->'fractionalTotals') > 0 THEN
    RAISE EXCEPTION 'billing_close_fractional_total: % bill(s) have a total that is not a whole number',
      jsonb_array_length(v_review->'fractionalTotals')
      USING ERRCODE = '23514', DETAIL = 'fractional_total';
  END IF;

  IF _digest IS NULL OR _digest IS DISTINCT FROM v_review->>'digest' THEN
    RAISE EXCEPTION 'billing_close_totals_changed: the period''s totals changed after they were reviewed'
      USING ERRCODE = '23514', DETAIL = 'totals_changed';
  END IF;

  SELECT COALESCE(array_agg(a ORDER BY a), '{}'::text[])
  INTO v_missing
  FROM jsonb_array_elements_text(v_review->'acknowledgements') AS a
  -- COALESCE: a NULL element would make the comparison NULL, which must
  -- count as not acknowledged.
  WHERE NOT COALESCE(a = ANY (_acknowledged), false);

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION 'billing_close_acknowledgement_missing: %', array_to_string(v_missing, ', ')
      USING ERRCODE = '23514', DETAIL = array_to_string(v_missing, ',');
  END IF;

  PERFORM set_config('mgm.billing_period_close', _period_id::text, true);

  UPDATE billing_periods bp
  SET status = 'closed', closed_at = now()
  WHERE bp.id = _period_id
  RETURNING bp.* INTO v_period;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  -- Cannot happen under the row lock taken above; checked so that no audit
  -- row is ever written for a close that changed nothing.
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'billing_period_not_found: the billing period does not exist or is not yours to close'
      USING ERRCODE = 'P0002';
  END IF;

  PERFORM set_config('mgm.billing_period_close', '', true);

  FOR v_bill IN
    SELECT li.id
    FROM billing_line_items li
    WHERE li.billing_period_id = _period_id
    ORDER BY li.created_at, li.id
  LOOP
    SELECT i.invoice_number, i.issue_date INTO v_issued
    FROM fn_billing_line_item_issue(v_bill.id, false) AS i;
    IF v_issued.invoice_number IS NOT NULL THEN
      v_numbered := v_numbered + 1;
    END IF;
  END LOOP;
  v_issue_date := (now() AT TIME ZONE v_period.timezone)::date;

  PERFORM set_config('mgm.billing_audit_writer', 'on', true);
  INSERT INTO billing_audit_log (
    billing_period_id, event_type, actor_user_id, actor_kind, details
  ) VALUES (
    v_period.id, 'period_closed', auth.uid(), 'human',
    jsonb_build_object(
      'digest', v_review->'digest',
      'acknowledged', v_review->'acknowledgements',
      'bill_count', v_review->'billCount',
      'total_amount', v_review->'totalAmount',
      'currency', v_review->'currency',
      'unresolved', v_review->'unbilled',
      'unmetered', v_review->'unmetered',
      'issue_date', v_issue_date,
      'bills_numbered', v_numbered
    )
  );
  PERFORM set_config('mgm.billing_audit_writer', '', true);

  RETURN NEXT v_period;
END;
$$;

REVOKE EXECUTE ON FUNCTION fn_close_billing_period(UUID, TEXT, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION fn_close_billing_period(UUID, TEXT, TEXT[]) TO authenticated, service_role;

-- ═════════════════════════════════════════════════════════════════════════════
-- 4. A bill's issue date and number are written by the issue function
-- ═════════════════════════════════════════════════════════════════════════════
--
-- A posting to an organization's books takes issue_date as its date and
-- invoice_number as its reference, so neither may be set, changed or cleared
-- by a request a signed-in person sends straight to the database API. RLS
-- cannot say that: it is row-level, and the staff policy lets a manager
-- update the row.
--
-- The trigger refuses a write of either column by an API role that carries a
-- person (authenticated, anon, and mgm_agent, which holds no write today)
-- unless mgm.billing_issue_writer names the bill, which only
-- fn_billing_line_item_issue sets, for the length of its own UPDATE. The API
-- roles cannot set it: PostgREST has no way to run SET, and set_config is
-- not in a schema it exposes. That stops holding if a function those roles
-- can execute sets the flag around any other write, so revisit then.
--
-- service_role and the owner are exempt, for the structural reason: they
-- bypass RLS and hold the table's privileges, so the trigger would add no
-- restriction a holder of that key could not undo. The restore runbook's
-- numbering step and the test fixtures run as them.
--
-- The columns are listed literally in the UPDATE OF filter and compared one
-- by one, so a resend of the stored values is accepted. On INSERT a bill
-- starts with neither. trg_billing_line_item_default_issue_date (section 1)
-- sorts before this trigger, so a date it fills in is compared here too.
CREATE FUNCTION fn_billing_line_item_issue_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon', 'mgm_agent') THEN
    RETURN NEW;
  END IF;

  IF COALESCE(current_setting('mgm.billing_issue_writer', true), '') = NEW.id::text THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.invoice_number IS NOT NULL OR NEW.issue_date IS NOT NULL THEN
      RAISE EXCEPTION 'billing_line_item_issue_guarded: a bill gets its issue date and invoice number when it is issued'
        USING ERRCODE = '23514', DETAIL = 'issue_guarded';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
     OR NEW.issue_date IS DISTINCT FROM OLD.issue_date
  THEN
    RAISE EXCEPTION 'billing_line_item_issue_guarded: a bill''s issue date and invoice number are set when it is issued and do not change'
      USING ERRCODE = '23514', DETAIL = 'issue_guarded';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION fn_billing_line_item_issue_guard() FROM PUBLIC, anon;

CREATE TRIGGER trg_billing_line_item_issue_guard
  BEFORE INSERT OR UPDATE OF invoice_number, issue_date ON billing_line_items
  FOR EACH ROW
  EXECUTE FUNCTION fn_billing_line_item_issue_guard();
