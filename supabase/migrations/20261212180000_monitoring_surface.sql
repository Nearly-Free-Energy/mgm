-- Monitoring's surface (#473, MON 6; RFC #454 § 7.1; ADR-011): a rule set
-- again with what it already holds changes nothing, and the checking times
-- the surface reads count MON 5's attempts.
--
--  1. What this changes: two functions of 20261209110000 are re-issued,
--     and nothing else: no table, no policy, no grant on a table. The
--     views, watchers and action of MON 6 read and write through these
--     functions and the policies 20261209110000 defines.
--     a. fn_monitoring_set_rule, so that a call with the enabled flag and
--        params a rule already has changes nothing: the ON CONFLICT update
--        runs only when either differs, and the row is read back otherwise.
--        Before, a repeated call moved updated_at and updated_by, so a
--        second identical send of monitoring.set-rule wrote a row; the
--        action declares repeat "safe" (RFC § 7.1), and the twice-sent test
--        (src/lib/gui/__tests__/repeat/monitoring.ts) sends it twice. A
--        rule's updated_by and updated_at are who changed it last and when
--        (20261209110000 header item 8), and a call that changes nothing is
--        not a change. Its checks, their order, its codes and its grants are
--        unchanged.
--     b. fn_monitoring_health (header item 4), whose checks, their order,
--        its codes, its grants and its columns are unchanged.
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
--  4. fn_monitoring_health's last_attempt_at is the later of its state
--     rows' last_attempt_at and its monitoring_microgrid_attempts row
--     (20261209140000 header items 3a and 4c). A microgrid has a state row
--     only once an evaluation is applied, so a microgrid whose reads failed,
--     or that was skipped, from its first check had no attempt here before:
--     the monitoring.checking watcher showed it as never checked (warn)
--     rather than as checks not completing (critical). The attempts row is
--     stamped by fn_monitoring_mark_attempt and by fn_monitoring_apply, so
--     it is never older than the state rows' attempts; reading both keeps
--     the answer right for a state row stamped without it. The function
--     reads the table as its owner: no API role holds anything on it (3a).
--     Both times are also NULL when they are older than the time
--     Monitoring was last turned on for the organization
--     (fn_monitoring_turned_on_at, 20261209140000 header item 4e), as the
--     job treats a state row last evaluated before it as absent: turning
--     Monitoring back on after a long time off shows a microgrid as not
--     checked yet (warn), not as not checked for ten minutes (critical),
--     until the job's first check. While Monitoring is off the times since
--     it was last turned on are kept, so an open incident still shows when
--     its microgrid was last checked. If the job stops stamping the
--     attempts row, or 4e's meaning of "last turned on" changes, revisit.
--
--  5. Rollback: re-issue fn_monitoring_set_rule and fn_monitoring_health
--     as 20261209110000 defines them.
--
-- Idempotent: CREATE OR REPLACE and grants that converge.

-- ── fn_monitoring_set_rule, unchanged when nothing changes ──────────────
-- Header item 1a. As 20261209110000 defines it, but for the WHERE on the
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

-- ── fn_monitoring_health, with MON 5's attempts ─────────────────────────
-- Header items 1b and 4. As 20261209110000 defines it, but for the
-- attempts row and the time Monitoring was last turned on. One row per
-- microgrid of the organization, times only:
--   last_evaluated_at  the latest evaluation of any of its state rows;
--   last_attempt_at    the later of its state rows' last attempt and its
--                      monitoring_microgrid_attempts row;
-- each NULL when there is none, or when it is older than the time
-- Monitoring was last turned on. Refusals: monitoring_unauthenticated,
-- monitoring_arguments, monitoring_forbidden. It asks no plugin.
CREATE OR REPLACE FUNCTION public.fn_monitoring_health(_org_id UUID)
RETURNS TABLE (
  microgrid_id UUID,
  last_evaluated_at TIMESTAMPTZ,
  last_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_on TIMESTAMPTZ;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'monitoring_unauthenticated: sign in to read monitoring health'
      USING ERRCODE = '42501', DETAIL = 'monitoring_unauthenticated';
  END IF;

  IF _org_id IS NULL THEN
    RAISE EXCEPTION 'monitoring_arguments: an organization'
      USING ERRCODE = '22023', DETAIL = 'monitoring_arguments';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'monitoring_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'monitoring_forbidden';
  END IF;

  -- NULL when Monitoring was never turned on through
  -- fn_mgm_set_plugin_enabled: then no time is set aside.
  v_on := public.fn_monitoring_turned_on_at(_org_id);

  RETURN QUERY
  SELECT t.id,
         CASE WHEN v_on IS NULL OR t.evaluated >= v_on THEN t.evaluated END,
         CASE WHEN v_on IS NULL OR t.attempted >= v_on THEN t.attempted END
    FROM (
      SELECT m.id,
             max(s.last_evaluated_at) AS evaluated,
             -- GREATEST skips a NULL: either side alone is the attempt.
             GREATEST(max(s.last_attempt_at), max(a.last_attempt_at)) AS attempted
        FROM public.microgrids m
        JOIN public.communities c ON c.id = m.community_id
        LEFT JOIN public.monitoring_detector_state s ON s.microgrid_id = m.id
        LEFT JOIN public.monitoring_microgrid_attempts a ON a.microgrid_id = m.id
       WHERE c.org_id = _org_id
       GROUP BY m.id
    ) t
   ORDER BY t.id;
END;
$$;

-- Header item 3.
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_health(UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_monitoring_health(UUID) TO authenticated;
