-- Monitoring's surface (#473, MON 6; RFC #454 § 7.1; ADR-011): a rule set
-- again with what it already holds changes nothing.
--
--  1. What this changes: fn_monitoring_set_rule (20261209110000) is
--     re-issued so that a call with the enabled flag and params a rule
--     already has changes nothing: the ON CONFLICT update runs only when
--     either differs, and the row is read back otherwise. Before, a
--     repeated call moved updated_at and updated_by, so a second identical
--     send of monitoring.set-rule wrote a row; the action declares repeat
--     "safe" (RFC § 7.1), and the twice-sent test
--     (src/lib/gui/__tests__/repeat/monitoring.ts) sends it twice. A rule's
--     updated_by and updated_at are who changed it last and when
--     (20261209110000 header item 8), and a call that changes nothing is
--     not a change. Its checks, their order, its codes and its grants are
--     unchanged, and nothing else is: no table, no policy, no other
--     function. The views, watchers and action of MON 6 read and write
--     through the functions and policies 20261209110000 defines.
--
--  2. Equality is jsonb's: params that differ only in key order or in how
--     a number is written ('3' and '3.0') are the same rule, as the rule's
--     check function (fn_monitoring_rule_params_error) reads them the same.
--     If params come to hold something whose text matters beyond its jsonb
--     value, revisit.
--
--  3. Grants: as 20261209110000 header item 6, decided by auth.uid(), which
--     the service role does not carry, so EXECUTE is revoked from PUBLIC,
--     anon and service_role and granted to authenticated alone. Nothing is
--     granted to mgm_agent.
--
--  4. Rollback: re-issue fn_monitoring_set_rule as 20261209110000 defines
--     it.
--
-- Idempotent: CREATE OR REPLACE and grants that converge.

-- ── fn_monitoring_set_rule, unchanged when nothing changes ──────────────
-- Header item 1. As 20261209110000 defines it, but for the WHERE on the
-- update and the read back of an unchanged row.
CREATE OR REPLACE FUNCTION public.fn_monitoring_set_rule(
  _microgrid_id UUID,
  _detector TEXT,
  _enabled BOOLEAN,
  _params JSONB
)
RETURNS public.monitoring_rules
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_org UUID;
  v_problem TEXT;
  v_constraint TEXT;
  v_row public.monitoring_rules%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'monitoring_unauthenticated: sign in to change a monitoring rule'
      USING ERRCODE = '42501', DETAIL = 'monitoring_unauthenticated';
  END IF;

  IF _microgrid_id IS NULL OR _detector IS NULL OR _enabled IS NULL OR _params IS NULL
     OR jsonb_typeof(_params) <> 'object' THEN
    RAISE EXCEPTION 'monitoring_arguments: a microgrid, a detector, whether it is enabled, and params as an object'
      USING ERRCODE = '22023', DETAIL = 'monitoring_arguments';
  END IF;

  -- An unknown microgrid and one the caller may not access get the same
  -- answer.
  SELECT c.org_id
    INTO v_org
    FROM public.microgrids m
    JOIN public.communities c ON c.id = m.community_id
   WHERE m.id = _microgrid_id
     AND user_can_access_microgrid(m.id);
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'monitoring_forbidden: no such microgrid, or no access to it'
      USING ERRCODE = '42501', DETAIL = 'monitoring_forbidden';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(v_org, 'monitoring') THEN
    RAISE EXCEPTION 'monitoring_disabled: Monitoring is off for this organization'
      USING ERRCODE = '55000', DETAIL = 'monitoring_disabled';
  END IF;

  v_problem := public.fn_monitoring_rule_params_error(_detector, _params);
  IF v_problem = 'detector:unknown' THEN
    RAISE EXCEPTION 'monitoring_detector_unknown: no such detector %', _detector
      USING ERRCODE = '22023', DETAIL = 'monitoring_detector_unknown';
  ELSIF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'monitoring_params_invalid: %', v_problem
      USING ERRCODE = '22023', DETAIL = 'monitoring_params_invalid', HINT = v_problem;
  END IF;

  BEGIN
    INSERT INTO public.monitoring_rules (microgrid_id, detector, enabled, params, updated_by)
    VALUES (_microgrid_id, _detector, _enabled, _params, v_uid)
    ON CONFLICT (microgrid_id, detector)
    DO UPDATE SET
      enabled = EXCLUDED.enabled,
      params = EXCLUDED.params,
      updated_at = GREATEST(now(), public.monitoring_rules.updated_at),
      updated_by = EXCLUDED.updated_by
    WHERE (public.monitoring_rules.enabled, public.monitoring_rules.params)
          IS DISTINCT FROM (EXCLUDED.enabled, EXCLUDED.params)
    RETURNING * INTO v_row;
  EXCEPTION WHEN check_violation THEN
    -- The params function and the detector CHECK list the same detectors
    -- (header item 2); this answers the CHECK's refusal alike if they ever
    -- differ.
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint = 'monitoring_rules_detector_known' THEN
      RAISE EXCEPTION 'monitoring_detector_unknown: no such detector %', _detector
        USING ERRCODE = '22023', DETAIL = 'monitoring_detector_unknown';
    END IF;
    RAISE;
  END;

  -- The same rule again: the row the conflict found, as it was. The
  -- update's WHERE left it locked for this transaction.
  IF v_row.id IS NULL THEN
    SELECT * INTO v_row FROM public.monitoring_rules r
     WHERE r.microgrid_id = _microgrid_id AND r.detector = _detector;
  END IF;

  RETURN v_row;
END;
$$;

-- Header item 3: decided by auth.uid(), which the service role does not
-- carry, so authenticated alone (the operations functions' exception to the
-- definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_set_rule(UUID, TEXT, BOOLEAN, JSONB) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_monitoring_set_rule(UUID, TEXT, BOOLEAN, JSONB) TO authenticated;
