-- fn_payment_close_unpaid: a manager closes an open checkout attempt that
-- the provider has not reported paid, without settling the bill (#85,
-- item 3).
--
-- An open attempt (pending or confirmation_pending) ends only when the
-- provider reports it final or the bill's amount changes. While it is open
-- the bill cannot get a new attempt (fn_payment_reserve_checkout), and
-- reconciliation (fn_payment_reconcile) takes only needs_reconciliation
-- attempts and marks the bill paid. So a checkout the payer abandoned, which
-- Pesapal never finalizes, kept the bill from getting a new one.
--
-- PaymentsCapability.closeUnpaidAttempt (src/lib/payments/capability.ts)
-- asks the provider about the attempt first and records what it verifies,
-- as Refresh status does. Only an attempt that is still open after that
-- reaches this function, which:
--
--   1. locks the bill, then the attempt, in that order, as
--      fn_payment_commit_verification and fn_payment_reconcile do;
--   2. refuses an actor who is not a super admin or an org manager of the
--      attempt's organization (42501), as fn_payment_reconcile does;
--   3. answers 'already_closed' for an attempt it closed before, so a
--      repeated send changes nothing (the action is repeat "safe");
--   4. refuses an attempt that is not open (DETAIL attempt_not_open), one
--      with no tracking id, whose outcome must be investigated with the
--      provider (DETAIL unknown_outcome), and one holding a completed
--      receipt (DETAIL attempt_paid);
--   5. marks it failed with failure_code closed_unpaid, and records who
--      closed it, when, and the client they acted through in resolved_by,
--      resolved_at and resolve_notes. The bill's payment status does not
--      change: no checkout was ever paid.
--
-- A payment the payer completes on the closed checkout afterwards is still
-- recorded when Pesapal notifies MGM or the payer comes back:
-- fn_payment_commit_verification takes a completed receipt on a failed
-- attempt, marks the bill paid if nothing else has, and otherwise moves the
-- attempt to needs_reconciliation (balance_mismatch). Nothing re-checks a
-- closed attempt on a schedule. If commit_verification stops accepting a
-- receipt on a failed attempt, revisit this.
--
-- Service role only, as the other payment write functions are: the
-- capability calls it after composePayments has checked the session and the
-- organization.

CREATE FUNCTION fn_payment_close_unpaid(_attempt_id uuid, _actor uuid, _actor_client_id uuid DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a payment_attempts; b billing_line_items;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id = _attempt_id;
 IF a.id IS NULL THEN
  RAISE EXCEPTION 'payment attempt not found' USING ERRCODE = 'P0002', DETAIL = 'attempt_not_found';
 END IF;
 SELECT * INTO b FROM billing_line_items WHERE id = a.line_item_id FOR UPDATE;
 SELECT * INTO a FROM payment_attempts WHERE id = _attempt_id FOR UPDATE;
 IF NOT EXISTS (
   SELECT 1 FROM user_roles
   WHERE user_id = _actor
     AND (role = 'super_admin' OR (role = 'org_manager' AND scope_type = 'org' AND scope_id = a.org_id))
 ) THEN
  RAISE EXCEPTION 'manager authorization required' USING ERRCODE = '42501', DETAIL = 'forbidden';
 END IF;
 IF a.status = 'failed' AND a.failure_code = 'closed_unpaid' THEN
  RETURN 'already_closed';
 END IF;
 IF a.status NOT IN ('pending', 'confirmation_pending') THEN
  RAISE EXCEPTION 'attempt is not open' USING ERRCODE = 'P0001', DETAIL = 'attempt_not_open';
 END IF;
 IF a.provider_tracking_id IS NULL THEN
  RAISE EXCEPTION 'unknown submission outcome must be investigated with provider' USING ERRCODE = 'P0001', DETAIL = 'unknown_outcome';
 END IF;
 IF EXISTS (SELECT 1 FROM payment_receipts WHERE attempt_id = a.id AND provider_status = 'completed') THEN
  RAISE EXCEPTION 'attempt holds a completed receipt' USING ERRCODE = 'P0001', DETAIL = 'attempt_paid';
 END IF;
 UPDATE payment_attempts
    SET status = 'failed',
        failure_code = 'closed_unpaid',
        failure_message = NULL,
        resolved_by = _actor,
        resolved_at = now(),
        resolve_notes = jsonb_build_object('action', 'close_unpaid', 'actor_client_id', _actor_client_id)::text
  WHERE id = a.id;
 RETURN 'closed';
END $$;

REVOKE ALL ON FUNCTION fn_payment_close_unpaid(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fn_payment_close_unpaid(uuid, uuid, uuid) TO service_role;
