-- #273 (ACM A7): the approval record says whether this call wrote it.
--
-- When a person approves a client sign-in on MGM's consent page, MGM emails
-- them which app was approved and when, and where to revoke it (ADR-008
-- decision 3, and its amendment of 30 Nov 2026 for the notice). The
-- approvals route (POST /api/auth/oauth/approvals) sends it once per
-- approval record, so a second click or a reload of the same sign-in sends
-- nothing more, while every new sign-in, a new `mgm login` on another
-- machine with a consent already given included, sends one.
--
-- fn_client_approval_record (20261126150000) answers 'ok' whether its
-- INSERT wrote the record or found it there, so the route cannot tell the
-- two apart. This adds recorded_now: true only when this call's INSERT
-- wrote the row (ROW_COUNT after ON CONFLICT DO NOTHING), false on every
-- other answer. Nothing else changes: the body is 20261126150000's, and so
-- are the comment and the grants (service_role only).
--
-- The return type changes, which CREATE OR REPLACE cannot do, so the
-- function is dropped and created again in this one migration. DROP loses
-- the comment and the grants, so both are restated below. Nothing in the
-- database depends on the function (no view, and the hook does not call
-- it). An app built before this migration reads the first four columns
-- only and ignores the fifth, so the migration may be pushed before the
-- release that reads it.

DROP FUNCTION public.fn_client_approval_record(TEXT, UUID);

-- Writes the approval the hook uses up when the client exchanges its code.
-- The record is for _user_id, the person whose cookie session the server
-- checked; the browser then asks Supabase Auth for the code with that same
-- session, which binds the authorization to them. A record whose
-- authorization another person recorded first is not written, and the
-- answer is 'unknown'.
--
-- A record takes its authorization's created_at rather than the time of the
-- click, or the click's if that is earlier (Supabase Auth's clock running
-- ahead of the database's). The hook counts a record for ten minutes from
-- created_at, and an authorization lives ten minutes from its own created_at
-- by default, so a record ends with the sign-in it was written for, give or
-- take the skew between the two clocks, rather than up to ten minutes after
-- it. The person's own exchange loses nothing: its code works only until the
-- authorization expires (ADR-008 decision 3). If the hook's window or
-- Supabase Auth's lifetime changes, or Supabase Auth stops setting
-- created_at when it creates the authorization, revisit this.
--
-- recorded_now is true only for the call whose INSERT wrote the record; the
-- approvals route emails the notice on it. If the record ever becomes
-- writable by another path, or one authorization may hold several records,
-- revisit what the route counts as a fresh approval.
CREATE FUNCTION public.fn_client_approval_record(_authorization_id TEXT, _user_id UUID)
RETURNS TABLE (outcome TEXT, client_id UUID, kind TEXT, label TEXT, recorded_now BOOLEAN)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  _read RECORD;
  _started TIMESTAMPTZ;
  _written INTEGER;
BEGIN
  SELECT r.outcome, r.client_id, r.kind, r.label INTO _read
    FROM public.fn_client_authorization_read(_authorization_id, _user_id) AS r;
  IF _read.outcome IS DISTINCT FROM 'ok' THEN
    RETURN QUERY SELECT _read.outcome, NULL::uuid, NULL::text, NULL::text, false;
    RETURN;
  END IF;

  SELECT a.created_at INTO _started
    FROM auth.oauth_authorizations AS a
   WHERE a.authorization_id = _authorization_id;
  IF _started IS NULL THEN
    -- Gone since the read above: Supabase Auth cleans up old authorizations.
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, false;
    RETURN;
  END IF;

  INSERT INTO public.mgm_client_approvals (user_id, client_id, authorization_id, created_at)
  VALUES (_user_id, _read.client_id, _authorization_id, LEAST(_started, now()))
  ON CONFLICT ON CONSTRAINT mgm_client_approvals_authorization_id_key DO NOTHING;
  GET DIAGNOSTICS _written = ROW_COUNT;

  IF NOT EXISTS (
    SELECT 1 FROM public.mgm_client_approvals AS a
     WHERE a.authorization_id = _authorization_id AND a.user_id = _user_id
  ) THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, false;
    RETURN;
  END IF;

  RETURN QUERY SELECT 'ok'::text, _read.client_id, _read.kind, _read.label, _written > 0;
END;
$$;

COMMENT ON FUNCTION public.fn_client_approval_record(TEXT, UUID) IS
  'Records a person''s approval of one client sign-in, once per authorization, for the access-token hook to use up (ADR-008 decision 2); recorded_now is true only for the call that wrote the record. service_role only, after getUser().';

-- No signed-in caller may run it: a token holder could otherwise approve a
-- sign-in without passing through the consent page. Revoking from PUBLIC
-- also keeps the assistant's role (mgm_agent, #274) out.
REVOKE EXECUTE ON FUNCTION public.fn_client_approval_record(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_client_approval_record(TEXT, UUID) TO service_role;
