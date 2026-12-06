-- Keep checking a checkout after the retry limit while its attempt is open (#85, item 1).
--
-- Before: the reconcile worker's lease, fn_payment_due_notifications (last
-- issued by 20261010202643_payments_integrity.sql), took only received,
-- failed and processing rows below 12 tries. A notification whose checkout
-- Pesapal kept reporting as not final was dead-lettered on its twelfth pass,
-- about seven hours after the first, and never checked again: the worker's
-- enqueue skips an existing row, so a payment completed after that was
-- recorded only if Pesapal's notification arrived, the payer came back to
-- the callback, or someone pressed Refresh status.
--
-- After: the lease also takes a dead-lettered row once a day while the
-- attempt it names (by merchant_reference, which payment_attempts holds
-- UNIQUE) is still open (pending or confirmation_pending) and the row is
-- less than 14 days old. The application's failure write
-- (markNotification in src/lib/payments/infrastructure/supabase-repository.ts)
-- puts such a row back in dead_letter with its next check a day ahead
-- (notificationRetryDelaySeconds), so each slow check is one lease and one
-- write, counted as a try like any other. A row whose attempt has ended, or
-- that is 14 days old, is left as it is. The 12, the day and the 14 days are
-- written in the repository too (NOTIFICATION_TRY_LIMIT,
-- NOTIFICATION_RECHECK_SECONDS, NOTIFICATION_RECHECK_DAYS): change them
-- together, here in a new migration.
--
-- A row a crashed pass left in processing at the limit is dead-lettered by
-- the first statement as before, now with its next check a day ahead, so
-- the slow checks do not take it again five minutes later.
--
-- Unchanged: the limit of 12, the five-minute lease, the batch bound of 50,
-- the grants (the service role only), and every row that is not
-- dead-lettered.

CREATE OR REPLACE FUNCTION fn_payment_due_notifications(_limit integer DEFAULT 50)
RETURNS SETOF payment_notifications
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE payment_notifications
     SET status = 'dead_letter',
         last_error = COALESCE(last_error, 'retry_limit'),
         next_retry_at = now() + interval '1 day'
   WHERE status IN ('received', 'failed', 'processing')
     AND next_retry_at <= now()
     AND attempt_count >= 12;

  RETURN QUERY
  UPDATE payment_notifications
     SET status = 'processing',
         attempt_count = attempt_count + 1,
         next_retry_at = now() + interval '5 minutes'
   WHERE id IN (
     SELECT n.id
       FROM payment_notifications n
      WHERE n.next_retry_at <= now()
        AND (
          (n.status IN ('received', 'failed', 'processing') AND n.attempt_count < 12)
          OR (
            n.status = 'dead_letter'
            AND n.created_at > now() - interval '14 days'
            AND EXISTS (
              SELECT 1
                FROM payment_attempts a
               WHERE a.merchant_reference = n.merchant_reference
                 AND a.status IN ('pending', 'confirmation_pending')
            )
          )
        )
      ORDER BY n.next_retry_at
      LIMIT LEAST(GREATEST(COALESCE(_limit, 50), 1), 50)
      FOR UPDATE OF n SKIP LOCKED
   )
  RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION fn_payment_due_notifications(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fn_payment_due_notifications(integer) TO service_role;
