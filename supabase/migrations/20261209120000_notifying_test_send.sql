-- Notifying's test send, and a subscribe that leaves an unchanged
-- subscription as it is (#470, NTF 3; RFC #454 § 4.8, § 7.2; ADR-011).
--
--  1. What this adds: public.notifying_test_sends, the count of a person's
--     test sends per day, and fn_notifying_test_send, the one function that
--     reads and writes it. The notifying.send-test action's route
--     (POST /api/organizations/[id]/notifying/test-send) calls the function
--     with the caller's own client; it answers the caller's own address on
--     each channel Notifying can reach them on, and the route sends one test
--     notice through each channel itself, straight through the channel and
--     not through the outbox (RFC § 4.8). Nothing here writes a notice or a
--     delivery. It also re-issues fn_notifying_subscribe (section 3).
--
--  2. The limit: at most 5 test sends per person per day (the UTC date),
--     whatever the organization, counted here because the per-person
--     limits in src/lib/runtime/client-limits.ts never count a browser
--     session (RFC § 4.8, answered on #454 on 9 December 2026). The count
--     is claimed before the route sends, so a send that then fails still
--     counts: the limit bounds the mail a person can cause, not the mail
--     that arrives. The sixth call of a day raises notifying_test_limit and
--     writes nothing. src/lib/notifying/test-notice.ts states the same number
--     (NOTIFYING_TEST_SENDS_PER_DAY) for the page's copy;
--     notifying_test_send.test.ts fails while the two differ.
--
--  3. fn_notifying_subscribe (20261208150000) is re-issued so that a call
--     with the minimum severity a subscription already has changes nothing:
--     the ON CONFLICT update runs only when the severity differs, and the
--     row is read back otherwise. Before, a repeated call moved updated_at,
--     so a second identical send of notifying.subscribe wrote a row; the
--     action declares repeat "safe", and the twice-sent test
--     (src/lib/gui/__tests__/repeat/notifying.ts) sends it twice. Its
--     checks, their order, its codes and its grants are unchanged.
--
--  4. Who reads what. notifying_test_sends has row security on and no
--     policy, and every privilege is revoked from PUBLIC, anon,
--     authenticated and service_role: only fn_notifying_test_send, a
--     definer function owned by postgres, reads or writes it. No grant to
--     mgm_agent, and the table is not in supabase_realtime. A later
--     GRANT ... ON ALL TABLES IN SCHEMA public would give the privileges
--     back; if one is ever written, revoke them on this table again in the
--     same migration. notifying_test_send.test.ts pins the privileges.
--
--  5. fn_notifying_test_send(_org_id) decides its caller by auth.uid(),
--     which the service role does not carry, so, like the other
--     person-facing Notifying functions (20261208150000 header item 5), it
--     REVOKEs EXECUTE FROM PUBLIC, anon, service_role and grants
--     authenticated alone. Refusals in order, each raised with its code as
--     DETAIL: notifying_unauthenticated (42501), notifying_arguments
--     (22023), notifying_forbidden (42501, user_can_access_org for the
--     caller: staff of the organization), notifying_disabled (55000,
--     mgm_plugin_enabled_for_org(org, 'notifying')), notifying_test_no_address
--     (55000, the caller's account has no email address), and
--     notifying_test_limit (54000, the day's sends are spent). Every refusal
--     before the limit counts nothing.
--
--  6. The channels it answers. Notifying reaches a person on the channels
--     the channel CHECKs list (20261208150000 header item 2), today only
--     'email', at their account's address, which is where NTF 2's claim
--     sends too. So it answers one row, ('email', the address), whatever
--     the caller subscribes to: a person can test delivery before choosing
--     a topic, and before any topic is registered. A later channel (RFC
--     § 4.7) adds its row here, with the person's address on it, in the
--     migration that adds it to the channel CHECKs. The address is the
--     caller's own and leaves the database only for this caller.
--
--  7. Old rows: each call deletes at most 100 rows of earlier days, of any
--     person, so the table holds about one row per person who sent a test
--     today. It takes them FOR UPDATE SKIP LOCKED, as the operations
--     retention pass does (20261126210000 header item 9c), so two people
--     sending tests at once neither wait on nor deadlock over the same old
--     rows: a row another call holds is left for a later call. The pass
--     waits for no lock, so the only wait in this function is on the
--     caller's own row for today, which no other person's call takes. A
--     person's rows go with their account (ON DELETE CASCADE).
--
--  8. Restore: the replica-mode load of data.sql fires no trigger, and this
--     table has none; the counts restored are a day's at most.
--
--  9. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_notifying_test_send(UUID);
--       DROP TABLE IF EXISTS public.notifying_test_sends;
--     then re-issue fn_notifying_subscribe as 20261208150000 defines it.
--
-- Idempotent: CREATE ... IF NOT EXISTS, CREATE OR REPLACE, and grants that
-- converge, so a re-run converges on the same state.

-- ── 1. public.notifying_test_sends ──────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.notifying_test_sends (
  user_id  UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day      DATE NOT NULL,
  sends    INTEGER NOT NULL,

  CONSTRAINT notifying_test_sends_pkey PRIMARY KEY (user_id, day),
  CONSTRAINT notifying_test_sends_counted CHECK (sends >= 1)
);

-- Header item 7: the pass over earlier days reads by day.
CREATE INDEX IF NOT EXISTS notifying_test_sends_day_idx ON public.notifying_test_sends (day);

-- Header item 4.
ALTER TABLE public.notifying_test_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notifying_test_sends FROM PUBLIC, anon, authenticated, service_role;

-- ── 2. fn_notifying_test_send ───────────────────────────────────────────
-- Header items 2, 5 and 6. Claims one of the caller's test sends for today
-- and answers, for each channel Notifying reaches them on, their address
-- there, with the day's count so far and the limit.
CREATE OR REPLACE FUNCTION public.fn_notifying_test_send(_org_id UUID)
RETURNS TABLE (
  channel TEXT,
  address TEXT,
  sends_today INTEGER,
  sends_per_day INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- Header item 2; src/lib/notifying/test-notice.ts states the same number.
  c_per_day CONSTANT INTEGER := 5;
  v_uid UUID := auth.uid();
  v_day DATE := (now() AT TIME ZONE 'UTC')::date;
  v_address TEXT;
  v_sends INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'notifying_unauthenticated: sign in to send a test notice'
      USING ERRCODE = '42501', DETAIL = 'notifying_unauthenticated';
  END IF;

  IF _org_id IS NULL THEN
    RAISE EXCEPTION 'notifying_arguments: an organization'
      USING ERRCODE = '22023', DETAIL = 'notifying_arguments';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'notifying_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'notifying_forbidden';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(_org_id, 'notifying') THEN
    RAISE EXCEPTION 'notifying_disabled: Notifying is off for this organization'
      USING ERRCODE = '55000', DETAIL = 'notifying_disabled';
  END IF;

  SELECT u.email INTO v_address FROM auth.users u WHERE u.id = v_uid;
  IF v_address IS NULL OR btrim(v_address) = '' THEN
    RAISE EXCEPTION 'notifying_test_no_address: this account has no email address'
      USING ERRCODE = '55000', DETAIL = 'notifying_test_no_address';
  END IF;

  -- Header item 7: earlier days go, a bounded number per call, skipping
  -- any row another call holds.
  DELETE FROM public.notifying_test_sends t
   WHERE (t.user_id, t.day) IN (
     SELECT o.user_id, o.day FROM public.notifying_test_sends o
      WHERE o.day < v_day
      ORDER BY o.day
      LIMIT 100
        FOR UPDATE SKIP LOCKED
   );

  -- One statement, so two calls at once cannot both take the last send.
  INSERT INTO public.notifying_test_sends AS t (user_id, day, sends)
  VALUES (v_uid, v_day, 1)
  ON CONFLICT (user_id, day) DO UPDATE SET sends = t.sends + 1
   WHERE t.sends < c_per_day
  RETURNING t.sends INTO v_sends;

  IF v_sends IS NULL THEN
    RAISE EXCEPTION 'notifying_test_limit: today''s test sends are spent'
      USING ERRCODE = '54000', DETAIL = 'notifying_test_limit';
  END IF;

  -- Header item 6: email, at the account's address.
  RETURN QUERY SELECT 'email'::TEXT, v_address, v_sends, c_per_day;
END;
$$;

-- Header item 5: decided by auth.uid(), which the service role does not
-- carry, so authenticated alone (the operations functions' exception to the
-- definer convention, as the other person-facing Notifying functions).
REVOKE EXECUTE ON FUNCTION public.fn_notifying_test_send(UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_test_send(UUID) TO authenticated;

-- ── 3. fn_notifying_subscribe, unchanged when nothing changes ───────────
-- Header item 3. As 20261208150000 defines it, but for the WHERE on the
-- update and the read back of an unchanged row.
CREATE OR REPLACE FUNCTION public.fn_notifying_subscribe(
  _org_id UUID,
  _topic TEXT,
  _channel TEXT,
  _minimum_severity TEXT
)
RETURNS public.notifying_subscriptions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.notifying_subscriptions%ROWTYPE;
  v_constraint TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'notifying_unauthenticated: sign in to subscribe'
      USING ERRCODE = '42501', DETAIL = 'notifying_unauthenticated';
  END IF;

  IF _org_id IS NULL OR _topic IS NULL OR _channel IS NULL
     OR _minimum_severity IS NULL OR _minimum_severity NOT IN ('info', 'warn', 'critical') THEN
    RAISE EXCEPTION 'notifying_arguments: an organization, a topic, a channel and a minimum severity of info, warn or critical'
      USING ERRCODE = '22023', DETAIL = 'notifying_arguments';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'notifying_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'notifying_forbidden';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(_org_id, 'notifying') THEN
    RAISE EXCEPTION 'notifying_disabled: Notifying is off for this organization'
      USING ERRCODE = '55000', DETAIL = 'notifying_disabled';
  END IF;

  BEGIN
    INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
    VALUES (v_uid, _org_id, _topic, _channel, _minimum_severity)
    ON CONFLICT (user_id, org_id, topic, channel)
    DO UPDATE SET
      minimum_severity = EXCLUDED.minimum_severity,
      updated_at = GREATEST(now(), public.notifying_subscriptions.created_at)
    WHERE public.notifying_subscriptions.minimum_severity IS DISTINCT FROM EXCLUDED.minimum_severity
    RETURNING * INTO v_row;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint = 'notifying_subscriptions_topic_known' THEN
      RAISE EXCEPTION 'notifying_topic_unknown: no such topic'
        USING ERRCODE = '22023', DETAIL = 'notifying_topic_unknown';
    ELSIF v_constraint = 'notifying_subscriptions_channel_known' THEN
      RAISE EXCEPTION 'notifying_channel_unknown: no such channel'
        USING ERRCODE = '22023', DETAIL = 'notifying_channel_unknown';
    END IF;
    RAISE;
  END;

  -- The same severity again: the row the conflict found, as it was. The
  -- update's WHERE left it locked for this transaction.
  IF v_row.id IS NULL THEN
    SELECT * INTO v_row FROM public.notifying_subscriptions s
     WHERE s.user_id = v_uid AND s.org_id = _org_id AND s.topic = _topic AND s.channel = _channel;
  END IF;

  RETURN v_row;
END;
$$;

-- As 20261208150000 header item 5: decided by auth.uid(), which the service
-- role does not carry, so authenticated alone (the operations functions'
-- exception to the definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_notifying_subscribe(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_subscribe(UUID, TEXT, TEXT, TEXT) TO authenticated;
