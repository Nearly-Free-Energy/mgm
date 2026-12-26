-- #297, #273 (ADR-008 decision 5): fn_client_sessions_end with no session
-- now ends a client in an order that also takes a session committed by a
-- sign-in in flight, and revokes a consent granted later than the ending
-- transaction began. The signature, the answers, the with-session path,
-- SECURITY DEFINER, search_path, owner and grants are those of
-- 20261126170000, whose header still describes the function.
--
-- With no session it now:
--   1. uses up the person's approval records for the client that the token
--      hook has not used;
--   2. revokes their consent for the client;
--   3. deletes every session they have for the client.
--
-- Why that order. Supabase Auth runs the access-token hook inside the
-- transaction of the authorization-code exchange that also creates the
-- session, and the hook uses up an approval record there, locking it
-- (UPDATE ... FOR UPDATE SKIP LOCKED, 20261126160100). So step 1 meets an
-- exchange in flight in one of three ways:
--   - the hook already holds the record: step 1 waits for the exchange to
--     commit, finds the record used and passes over it, and step 3, which
--     runs after the exchange committed, sees its session and deletes it;
--   - the hook has not reached the record: step 1 locks it first, the hook
--     skips it, finds no other, refuses with its 403, and the exchange rolls
--     back with no session;
--   - the exchange committed before this began: step 3 sees its session.
-- Deleting the sessions first, as 20261126170000 did, read them before an
-- exchange in flight had committed, so that exchange's session and its
-- refresh token outlived the end. Step 3 sees what step 1 waited for only
-- because each statement of a VOLATILE function under READ COMMITTED takes
-- a fresh snapshot (PostgREST's and the routes' level). Revisit this order
-- if the hook stops using up the record inside the transaction that creates
-- the session, stops locking it, or if this function comes to run under
-- REPEATABLE READ or SERIALIZABLE (step 1 would then fail with 40001
-- instead of waiting). Consent before sessions is also the order of
-- Supabase Auth's own DELETE /user/oauth/grants (v2.198.0), so the two do
-- not lock one person's consent and sessions in opposite orders.
--
-- revoked_at is GREATEST(now(), granted_at). Supabase Auth v2.198.0 defines
-- oauth_consents_revoked_after_granted, CHECK (revoked_at IS NULL OR
-- revoked_at >= granted_at), and writes granted_at with its own clock, both
-- when it creates a consent and when it grants one again. now() is the start
-- of this transaction, so a consent granted again while this waits on a
-- lock, or by an Auth clock running ahead of the database's, would
-- otherwise fail the CHECK (23514) and roll back the whole end. The consent
-- is still revoked, as the caller asked. If Auth drops that CHECK, this is
-- still correct; if it renames granted_at, the function raises, as for the
-- other columns 20261126170000 lists.

CREATE OR REPLACE FUNCTION public.fn_client_sessions_end(_user_id UUID, _client_id UUID, _session_id UUID DEFAULT NULL)
RETURNS TABLE (outcome TEXT, sessions_ended INTEGER, consent_revoked BOOLEAN)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  _ended INTEGER := 0;
  _revoked INTEGER := 0;
BEGIN
  IF _user_id IS NULL OR _client_id IS NULL THEN
    RAISE EXCEPTION 'fn_client_sessions_end needs a person and a client' USING ERRCODE = '22004';
  END IF;

  IF _session_id IS NOT NULL THEN
    DELETE FROM auth.sessions AS s
     WHERE s.id = _session_id
       AND s.user_id = _user_id
       AND s.oauth_client_id = _client_id;
    GET DIAGNOSTICS _ended = ROW_COUNT;
    RETURN QUERY SELECT CASE WHEN _ended = 0 THEN 'not_found' ELSE 'ended' END::text, _ended, false;
    RETURN;
  END IF;

  -- 1. Approvals first: waits for, or wins against, a sign-in in flight (header).
  UPDATE public.mgm_client_approvals AS a
     SET used_at = now()
   WHERE a.user_id = _user_id
     AND a.client_id = _client_id
     AND a.used_at IS NULL;

  -- 2. The consent, never before the time Auth granted it (header).
  UPDATE auth.oauth_consents AS c
     SET revoked_at = GREATEST(now(), c.granted_at)
   WHERE c.user_id = _user_id
     AND c.client_id = _client_id
     AND c.revoked_at IS NULL;
  GET DIAGNOSTICS _revoked = ROW_COUNT;

  -- 3. Sessions last, with a snapshot taken after step 1's wait.
  DELETE FROM auth.sessions AS s
   WHERE s.user_id = _user_id
     AND s.oauth_client_id = _client_id;
  GET DIAGNOSTICS _ended = ROW_COUNT;

  RETURN QUERY SELECT 'ended'::text, _ended, _revoked > 0;
END;
$$;

COMMENT ON FUNCTION public.fn_client_sessions_end(UUID, UUID, UUID) IS
  'Ends a person''s client (ADR-008 decision 5): one session of it, or every session with the consent revoked and pending approvals used up, approvals first so a sign-in in flight keeps no session (20261201140000). service_role only, called by MGM routes after their own check.';

REVOKE EXECUTE ON FUNCTION public.fn_client_sessions_end(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_client_sessions_end(UUID, UUID, UUID) TO service_role;
