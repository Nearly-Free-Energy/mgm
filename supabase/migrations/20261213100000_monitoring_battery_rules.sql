-- Monitoring's battery rules and levels (#474, MON 7a; RFC #454 § 4.2,
-- § 4.4, § 5.3, § 5.4; ADR-011 decision 2).
--
--  1. What this changes, and nothing else (no new table, column, policy or
--     grant on a table):
--     a. the three detector CHECKs (monitoring_rules_detector_known,
--        monitoring_detector_state_detector_known,
--        monitoring_incidents_detector_known) are dropped and added again
--        with 'battery-charge' and 'battery-voltage' beside 'gateway-offline'
--        and 'grid-outage' (header item 2 of 20261209110000, which held the
--        battery detectors back for this migration);
--     b. fn_monitoring_rule_params_error and fn_monitoring_incident_facts_error
--        are re-issued with both battery detectors' parameter and fact
--        shapes (items 3 and 3a below);
--     c. fn_monitoring_apply is re-issued with the same signature, and one
--        change: an escalation is handed to Notifying only when it raises
--        the incident's severity (item 4);
--     d. one new person-facing read, fn_monitoring_coverage, for the rules
--        page's warning that a battery rule has had no usable reading
--        (item 7).
--     src/lib/monitoring/__tests__/sql-mirror.test.ts reads the three CHECKs
--     and both check functions from the newest migration that defines them
--     and fails while they and the detector registry differ but for the
--     detectors PENDING_SQL_DETECTORS holds back; both battery detectors
--     leave that map with this migration, which empties it.
--
--  2. Only a widening. Every list here names what 20261209110000 named and
--     more, and no stored row changes, so nothing is rewritten
--     (20261209110000 header item 3: a later migration may widen these, never
--     narrow what a stored row holds). ADD CONSTRAINT validates the existing
--     rows under a brief exclusive lock on each table; the three tables are
--     small (one row per microgrid and detector, per subject, per incident),
--     so the lock is short. Each list is still written ARRAY[...]::TEXT[],
--     the shape sql-mirror.test.ts parses.
--
--  3. battery-charge's shapes, the SQL mirror of
--     src/lib/monitoring/detectors/battery-charge.ts (checkParams and facts):
--       params   confirmations  whole, 2 to 10
--                quietMinutes   whole, 5 to 1440
--                reservePct     whole, 1 to 99    the critical level
--                cutoffPct      whole, 0 to 98    the inverter's cut-off
--                marginPct      whole, 1 to 20
--                levelsPct      a JSON array of 0 to 5 whole numbers, 1 to
--                               99, the warn levels, highest first; empty
--                               means the reserve is the only level
--       then, in checkParams' order: the reserve at or under the cut-off
--       (reservePct:cannot_fire), the levels not strictly descending or one
--       at or under the reserve (levelsPct:order), and the highest level
--       (the reserve when there is none) plus the margin at or above 100
--       (marginPct:cannot_resolve). The list is judged inline, item by item
--       through fn_monitoring_number_problem, so no new function is added
--       for it: an absent list is 'missing', one that is not a JSON array
--       'not_a_number', one longer than 5 'out_of_range', then the first item
--       that is not a whole number from 1 to 99 names its problem.
--       facts    opened, escalated  levelPct, readings, socPct
--                resolved           durationMs, readings, restorePct, socPct
--       socPct 0 to 100 (the charge read; the detector counts a charge
--       outside it as no reading), levelPct whole 1 to 99 (the level
--       crossed: a warn level or the reserve), restorePct whole 2 to 99 (the
--       highest level plus the margin, which checkParams keeps under 100).
--     monitoring_records.test.ts runs a table of params through both sides
--     and plays the detector's transitions through the facts function.
--
-- 3a. battery-voltage's shapes, the SQL mirror of
--     src/lib/monitoring/detectors/battery-voltage.ts:
--       params   confirmations, quietMinutes as every detector
--                warnV      2 to 1000, need not be whole
--                criticalV  2 to 1000, below warnV (criticalV:order)
--                cutoffV    1 to 1000, below criticalV (criticalV:cannot_fire)
--       facts    opened, escalated  levelV, packV, readings
--                resolved           durationMs, packV, readings
--       packV 1 to 1500 (the pack voltage read), levelV 2 to 1000 (the
--       level crossed, warnV or criticalV). The pack voltage is packV, not
--       the grid's voltageV (0 to 500), so each key has one meaning and one
--       range. The detector treats a pack voltage outside the rule's own
--       band, half the cut-off to twice the warn level, intersected with 1
--       to 1500 V (PACK_PLAUSIBLE_V), as no reading, so a value in 0.1 V or
--       mV units is never judged as a voltage, and every packV it reports is
--       inside this range. Its opening counts every reading that is not
--       charging (at rest or discharging; decided by tushabe on 12 December
--       2026, recorded on #454), and it resolves only on charging readings.
--
--  4. An escalation is mailed only when its severity rises (decided by
--     tushabe on 12 December 2026, recorded on #454; RFC § 5.3, § 5.4).
--     This restates 20261209140000 header item 4b's hand-over: while
--     Notifying is on, fn_monitoring_apply hands Notifying the notice of
--     each opening and each resolution, and of an escalation only when the
--     escalation's severity differs from the severity the incident held
--     before it, read under the row lock the stale check already took
--     (FOR UPDATE). Every escalation still updates the incident in MGM (its
--     severity, escalated_at and facts) and is counted in `escalated`;
--     `notices` counts only what was handed over. battery-charge escalates
--     once per level it falls through, warn while above the reserve and
--     critical at it, so a drain through three warn levels to the reserve
--     escalates three times and mails once, at the reserve.
--     Why the dedupe key stays '<incident>:escalated': a severity only rises,
--     and only from warn to critical (monitoring_incidents_severity_known
--     and the guard trigger, 20261209110000), so an incident hands over at
--     most one escalation, and the key is never used twice for different
--     notices. Before this change a second escalation of one incident came
--     back from fn_notifying_enqueue as the first's notice ('existing'), so
--     the critical mail of a drain through several warn levels was never
--     sent. A third severity, or a severity that may fall, would let one
--     incident hand over two escalations under one key; if either comes,
--     key the escalation by its severity ('<incident>:escalated:<severity>')
--     in the same migration.
--     This depends on the worker never planning an escalation whose
--     severity is below the incident's: the guard trigger refuses a falling
--     severity, which would roll the whole microgrid back on every check, so
--     every detector on it would stop. A rule changed while its incident is
--     open is where that could happen (battery-charge's levels counted
--     afresh), and step() in src/lib/monitoring/step.ts escalates only when
--     the severity rises, or the depth rises at the severity the incident
--     holds; monitoring_evaluate.test.ts changes a battery rule under an
--     open critical incident. If step() changes that, revisit this item.
--     Nothing else of the function changes: its checks, their order, its
--     codes, its cap of 64 evaluations, its locks and its grants are
--     20261209140000's.
--
--  5. Grants: as before. The check functions are executable by no API role
--     (20261209110000 header item 3); fn_monitoring_apply by service_role
--     alone (20261209140000 header item 5). Both are re-stated below.
--     fn_monitoring_coverage decides its caller by auth.uid(), which the
--     service role does not carry, so it REVOKEs EXECUTE FROM PUBLIC, anon,
--     service_role and grants authenticated alone, as fn_monitoring_health
--     does (20261209110000 header item 6). Nothing is granted to mgm_agent.
--
--  6. Rollback: drop fn_monitoring_coverage, and re-issue the three CHECKs,
--     both check functions and fn_monitoring_apply as 20261209110000 and
--     20261209140000 define them, after deleting the battery-charge and
--     battery-voltage rows of the three tables (the narrower CHECKs refuse
--     them).
--
--  7. fn_monitoring_coverage(_microgrid_id): per detector with a state row
--     on the microgrid, how many subjects it holds state for, how many of
--     them have had a usable reading, and the latest last_reading_at and
--     last_usable_at; counts and times only, never a subject's id. The rules
--     page warns from it, without refusing (decided with the plan on #474:
--     a refusal would need a live read of the site inside the person's
--     request, with the stored credential and a vendor's latency, and an
--     answer a repeated send could not keep), while a battery rule is on and
--     the site has been read for 30 minutes since the rule was last changed,
--     or since its last usable reading, with none usable since. Checks, in
--     order: a signed-in caller (monitoring_unauthenticated), the argument
--     (monitoring_arguments), access by user_can_access_microgrid
--     (monitoring_forbidden; an unknown microgrid answers alike). It asks no
--     plugin, as fn_monitoring_health does. It reads
--     monitoring_detector_state as its owner (no API role holds anything on
--     it), and sets aside rows and times from before Monitoring was last
--     turned on for the organization (fn_monitoring_turned_on_at), as the
--     job treats such rows as absent.
--
-- Idempotent: DROP CONSTRAINT IF EXISTS before each ADD, CREATE OR REPLACE,
-- and grants that converge.

-- ── 1a. The detector CHECKs ─────────────────────────────────────────────
ALTER TABLE public.monitoring_rules
  DROP CONSTRAINT IF EXISTS monitoring_rules_detector_known,
  ADD CONSTRAINT monitoring_rules_detector_known CHECK (detector = ANY (ARRAY['battery-charge', 'battery-voltage', 'gateway-offline', 'grid-outage']::TEXT[]));
ALTER TABLE public.monitoring_detector_state
  DROP CONSTRAINT IF EXISTS monitoring_detector_state_detector_known,
  ADD CONSTRAINT monitoring_detector_state_detector_known CHECK (detector = ANY (ARRAY['battery-charge', 'battery-voltage', 'gateway-offline', 'grid-outage']::TEXT[]));
ALTER TABLE public.monitoring_incidents
  DROP CONSTRAINT IF EXISTS monitoring_incidents_detector_known,
  ADD CONSTRAINT monitoring_incidents_detector_known CHECK (detector = ANY (ARRAY['battery-charge', 'battery-voltage', 'gateway-offline', 'grid-outage']::TEXT[]));

-- ── 1b. The check functions ─────────────────────────────────────────────
-- A rule's params against its detector's parameter schema (20261209110000
-- header item 3; this header item 3). The fields and ranges are those of
-- the detectors' checkParams:
--   every detector  confirmations  whole, 2 to 10   (CONFIRMATIONS, params.ts)
--                   quietMinutes   whole, 5 to 1440 (QUIET_MINUTES, params.ts)
--   grid-outage     floorV         1 to 400
--                   restoreV       1 to 400, above floorV
--   battery-charge  reservePct     whole, 1 to 99, above cutoffPct
--                   cutoffPct      whole, 0 to 98
--                   marginPct      whole, 1 to 20
--                   levelsPct      0 to 5 whole numbers, 1 to 99, strictly
--                                  descending, each above reservePct; the
--                                  first (else reservePct) plus marginPct
--                                  under 100
--   battery-voltage warnV          2 to 1000
--                   criticalV      2 to 1000, below warnV, above cutoffV
--                   cutoffV        1 to 1000
-- Fields are judged in checkParams' order (unknown keys, then the common
-- fields, then the detector's own numbers, then its list, then the
-- ordering), and the first problem is answered. If a detector's
-- checkParams changes, change this with it; monitoring_records.test.ts
-- fails until both agree.
CREATE OR REPLACE FUNCTION public.fn_monitoring_rule_params_error(_detector TEXT, _params JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fields TEXT[];
  v_key TEXT;
  v_problem TEXT;
  v_list JSONB;
  v_item JSONB;
  v_reserve NUMERIC;
BEGIN
  v_fields := CASE _detector
    WHEN 'gateway-offline' THEN ARRAY['confirmations', 'quietMinutes']
    WHEN 'grid-outage' THEN ARRAY['confirmations', 'quietMinutes', 'floorV', 'restoreV']
    WHEN 'battery-charge' THEN ARRAY['confirmations', 'quietMinutes', 'reservePct', 'cutoffPct', 'marginPct', 'levelsPct']
    WHEN 'battery-voltage' THEN ARRAY['confirmations', 'quietMinutes', 'warnV', 'criticalV', 'cutoffV']
  END;
  IF v_fields IS NULL THEN
    RETURN 'detector:unknown';
  END IF;

  IF _params IS NULL OR jsonb_typeof(_params) <> 'object' THEN
    RETURN 'params:not_a_number';
  END IF;
  IF octet_length(_params::text) > 1024 THEN
    RETURN 'params:too_large';
  END IF;

  FOR v_key IN SELECT k FROM jsonb_object_keys(_params) AS k ORDER BY k COLLATE "C" LOOP
    IF NOT (v_key = ANY (v_fields)) THEN
      RETURN v_key || ':unknown';
    END IF;
  END LOOP;

  v_problem := public.fn_monitoring_number_problem(_params, 'confirmations', 2, 10, TRUE);
  IF v_problem IS NOT NULL THEN RETURN 'confirmations:' || v_problem; END IF;
  v_problem := public.fn_monitoring_number_problem(_params, 'quietMinutes', 5, 1440, TRUE);
  IF v_problem IS NOT NULL THEN RETURN 'quietMinutes:' || v_problem; END IF;

  IF _detector = 'grid-outage' THEN
    v_problem := public.fn_monitoring_number_problem(_params, 'floorV', 1, 400, FALSE);
    IF v_problem IS NOT NULL THEN RETURN 'floorV:' || v_problem; END IF;
    v_problem := public.fn_monitoring_number_problem(_params, 'restoreV', 1, 400, FALSE);
    IF v_problem IS NOT NULL THEN RETURN 'restoreV:' || v_problem; END IF;
    IF (_params ->> 'restoreV')::NUMERIC <= (_params ->> 'floorV')::NUMERIC THEN
      RETURN 'restoreV:order';
    END IF;
  END IF;

  IF _detector = 'battery-charge' THEN
    v_problem := public.fn_monitoring_number_problem(_params, 'reservePct', 1, 99, TRUE);
    IF v_problem IS NOT NULL THEN RETURN 'reservePct:' || v_problem; END IF;
    v_problem := public.fn_monitoring_number_problem(_params, 'cutoffPct', 0, 98, TRUE);
    IF v_problem IS NOT NULL THEN RETURN 'cutoffPct:' || v_problem; END IF;
    v_problem := public.fn_monitoring_number_problem(_params, 'marginPct', 1, 20, TRUE);
    IF v_problem IS NOT NULL THEN RETURN 'marginPct:' || v_problem; END IF;
    -- The list, as readFields judges a list (params.ts): present, an array,
    -- 0 to 5 entries, then each entry in order.
    v_list := _params -> 'levelsPct';
    IF v_list IS NULL THEN RETURN 'levelsPct:missing'; END IF;
    IF jsonb_typeof(v_list) <> 'array' THEN RETURN 'levelsPct:not_a_number'; END IF;
    IF jsonb_array_length(v_list) > 5 THEN RETURN 'levelsPct:out_of_range'; END IF;
    FOR v_item IN SELECT e.value FROM jsonb_array_elements(v_list) WITH ORDINALITY AS e(value, n) ORDER BY e.n LOOP
      v_problem := public.fn_monitoring_number_problem(jsonb_build_object('v', v_item), 'v', 1, 99, TRUE);
      IF v_problem IS NOT NULL THEN RETURN 'levelsPct:' || v_problem; END IF;
    END LOOP;

    v_reserve := (_params ->> 'reservePct')::NUMERIC;
    IF v_reserve <= (_params ->> 'cutoffPct')::NUMERIC THEN
      RETURN 'reservePct:cannot_fire';
    END IF;
    IF EXISTS (
      SELECT 1
        FROM jsonb_array_elements(v_list) WITH ORDINALITY AS e(value, n)
       WHERE (e.value #>> '{}')::NUMERIC <= v_reserve
          OR (e.n > 1 AND (e.value #>> '{}')::NUMERIC >= (v_list ->> (e.n::INTEGER - 2))::NUMERIC)
    ) THEN
      RETURN 'levelsPct:order';
    END IF;
    IF COALESCE((v_list ->> 0)::NUMERIC, v_reserve) + (_params ->> 'marginPct')::NUMERIC >= 100 THEN
      RETURN 'marginPct:cannot_resolve';
    END IF;
  END IF;

  IF _detector = 'battery-voltage' THEN
    v_problem := public.fn_monitoring_number_problem(_params, 'warnV', 2, 1000, FALSE);
    IF v_problem IS NOT NULL THEN RETURN 'warnV:' || v_problem; END IF;
    v_problem := public.fn_monitoring_number_problem(_params, 'criticalV', 2, 1000, FALSE);
    IF v_problem IS NOT NULL THEN RETURN 'criticalV:' || v_problem; END IF;
    v_problem := public.fn_monitoring_number_problem(_params, 'cutoffV', 1, 1000, FALSE);
    IF v_problem IS NOT NULL THEN RETURN 'cutoffV:' || v_problem; END IF;
    IF (_params ->> 'criticalV')::NUMERIC >= (_params ->> 'warnV')::NUMERIC THEN
      RETURN 'criticalV:order';
    END IF;
    IF (_params ->> 'criticalV')::NUMERIC <= (_params ->> 'cutoffV')::NUMERIC THEN
      RETURN 'criticalV:cannot_fire';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

-- An incident's facts against the closed shapes its detector's transitions
-- produce (20261209110000 header item 3; this header item 3): exactly the
-- keys of one transition kind, each a JSON number in its range.
--   gateway-offline  opened    readings
--                    resolved  readings, durationMs
--   grid-outage      opened    voltageV, floorV, readings
--                    resolved  voltageV, restoreV, readings, durationMs
--   battery-charge   opened    socPct, levelPct, readings (escalated alike)
--                    resolved  socPct, restorePct, readings, durationMs
--   battery-voltage  opened    packV, levelV, readings (escalated alike)
--                    resolved  packV, readings, durationMs
-- readings is whole, 1 to 10 (a confirming run, at most the confirmations);
-- durationMs is whole, 0 to 10^12 (about 31 years); voltageV is 0 to 500
-- (GRID_PLAUSIBLE_MAX_V in grid-outage.ts); floorV and restoreV are a rule's
-- levels, 1 to 400; socPct is 0 to 100; levelPct is whole, 1 to 99;
-- restorePct is whole, 2 to 99; packV is 1 to 1500 (PACK_PLAUSIBLE_V in
-- battery-voltage.ts); levelV is 2 to 1000. If a detector's facts change,
-- change this with it; monitoring_records.test.ts fails until both agree.
CREATE OR REPLACE FUNCTION public.fn_monitoring_incident_facts_error(_detector TEXT, _facts JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_keys TEXT[];
  v_problem TEXT;
  v_field TEXT;
BEGIN
  IF _detector IS NULL OR _detector NOT IN ('battery-charge', 'battery-voltage', 'gateway-offline', 'grid-outage') THEN
    RETURN 'detector:unknown';
  END IF;
  IF _facts IS NULL OR jsonb_typeof(_facts) <> 'object' THEN
    RETURN 'facts:not_an_object';
  END IF;
  IF octet_length(_facts::text) > 512 THEN
    RETURN 'facts:too_large';
  END IF;

  v_keys := ARRAY(SELECT k FROM jsonb_object_keys(_facts) AS k ORDER BY k COLLATE "C");
  IF NOT (
    (_detector = 'gateway-offline' AND v_keys IN (ARRAY['readings'], ARRAY['durationMs', 'readings']))
    OR (_detector = 'grid-outage' AND v_keys IN (ARRAY['floorV', 'readings', 'voltageV'],
                                                 ARRAY['durationMs', 'readings', 'restoreV', 'voltageV']))
    OR (_detector = 'battery-charge' AND v_keys IN (ARRAY['levelPct', 'readings', 'socPct'],
                                                    ARRAY['durationMs', 'readings', 'restorePct', 'socPct']))
    OR (_detector = 'battery-voltage' AND v_keys IN (ARRAY['levelV', 'packV', 'readings'],
                                                     ARRAY['durationMs', 'packV', 'readings']))
  ) THEN
    RETURN 'facts:shape';
  END IF;

  FOREACH v_field IN ARRAY v_keys LOOP
    v_problem := CASE v_field
      WHEN 'readings'   THEN public.fn_monitoring_number_problem(_facts, v_field, 1, 10, TRUE)
      WHEN 'durationMs' THEN public.fn_monitoring_number_problem(_facts, v_field, 0, 1000000000000, TRUE)
      WHEN 'voltageV'   THEN public.fn_monitoring_number_problem(_facts, v_field, 0, 500, FALSE)
      WHEN 'floorV'     THEN public.fn_monitoring_number_problem(_facts, v_field, 1, 400, FALSE)
      WHEN 'restoreV'   THEN public.fn_monitoring_number_problem(_facts, v_field, 1, 400, FALSE)
      WHEN 'socPct'     THEN public.fn_monitoring_number_problem(_facts, v_field, 0, 100, FALSE)
      WHEN 'levelPct'   THEN public.fn_monitoring_number_problem(_facts, v_field, 1, 99, TRUE)
      WHEN 'restorePct' THEN public.fn_monitoring_number_problem(_facts, v_field, 2, 99, TRUE)
      WHEN 'packV'      THEN public.fn_monitoring_number_problem(_facts, v_field, 1, 1500, FALSE)
      WHEN 'levelV'     THEN public.fn_monitoring_number_problem(_facts, v_field, 2, 1000, FALSE)
    END;
    IF v_problem IS NOT NULL THEN
      RETURN v_field || ':' || v_problem;
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

-- 20261209110000 header item 3: the CHECKs, the triggers and the definer
-- functions call these as their owner; no API role may.
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_rule_params_error(TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_incident_facts_error(TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;

-- ── 1c. fn_monitoring_apply: an escalation mailed only when severity rises ─
-- Header item 4. As 20261209140000 defines it, but for v_previous_severity,
-- read under the lock the stale check took, and v_hand_over, which guards
-- the hand-over. The arguments are as 20261209140000 describes them:
--   { "detector": text, "subject_edge_id": uuid|null, "subject_device_id": uuid|null,
--     "read_evaluated_at": text|null,
--     "state": { ... },
--     "transition": null | { "kind", "severity", "at", "since", "facts",
--                            "incident_id", "notice_facts" } }
CREATE OR REPLACE FUNCTION public.fn_monitoring_apply(
  _worker UUID,
  _run UUID,
  _microgrid UUID,
  _turned_on_at TIMESTAMPTZ,
  _labels JSONB,
  _evaluations JSONB
)
RETURNS TABLE (
  disposition TEXT,
  opened INTEGER,
  escalated INTEGER,
  resolved INTEGER,
  unchecked INTEGER,
  notices INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org UUID;
  v_name TEXT;
  v_zone TEXT;
  v_turned_on TIMESTAMPTZ;
  v_e JSONB;
  v_s JSONB;
  v_t JSONB;
  v_edge UUID;
  v_device UUID;
  v_state public.monitoring_detector_state%ROWTYPE;
  v_found BOOLEAN;
  v_incident UUID;
  v_kind TEXT;
  v_previous_severity TEXT;
  v_hand_over BOOLEAN;
  v_opened INTEGER := 0;
  v_escalated INTEGER := 0;
  v_resolved INTEGER := 0;
  v_unchecked INTEGER := 0;
  v_notices INTEGER := 0;
  v_notifying BOOLEAN;
  v_enqueued RECORD;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _microgrid IS NULL OR _labels IS NULL OR _evaluations IS NULL
     OR jsonb_typeof(_labels) <> 'object' OR jsonb_typeof(_evaluations) <> 'array'
     OR jsonb_array_length(_evaluations) > 64 THEN
    RAISE EXCEPTION 'monitoring_apply_arguments: a worker, a run, a microgrid, labels and at most 64 evaluations'
      USING ERRCODE = '22023', DETAIL = 'monitoring_apply_arguments';
  END IF;

  -- Each evaluation's shape, and no condition twice.
  FOR v_e IN SELECT value FROM jsonb_array_elements(_evaluations) LOOP
    IF jsonb_typeof(v_e) <> 'object'
       OR jsonb_typeof(v_e -> 'detector') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_e -> 'state') IS DISTINCT FROM 'object'
       OR (v_e ? 'read_evaluated_at' AND jsonb_typeof(v_e -> 'read_evaluated_at') NOT IN ('string', 'null'))
       OR (v_e -> 'transition' IS NOT NULL AND jsonb_typeof(v_e -> 'transition') NOT IN ('object', 'null')) THEN
      RAISE EXCEPTION 'monitoring_apply_arguments: an evaluation of the wrong shape'
        USING ERRCODE = '22023', DETAIL = 'monitoring_apply_arguments';
    END IF;
    v_t := NULLIF(v_e -> 'transition', 'null'::JSONB);
    IF v_t IS NOT NULL AND (
         (v_t ->> 'kind') IS NULL OR (v_t ->> 'kind') NOT IN ('opened', 'escalated', 'resolved')
         OR (v_t ->> 'severity') IS NULL OR (v_t ->> 'severity') NOT IN ('warn', 'critical')
         OR (v_t ->> 'incident_id') IS NULL
         OR jsonb_typeof(v_t -> 'facts') IS DISTINCT FROM 'object'
         OR jsonb_typeof(v_t -> 'notice_facts') IS DISTINCT FROM 'object'
         OR (v_t -> 'notice_facts' ->> 'incidentId') IS DISTINCT FROM (v_t ->> 'incident_id')
         OR (v_t -> 'notice_facts' ->> 'microgridId') IS DISTINCT FROM _microgrid::TEXT
         OR (v_t ->> 'at') IS NULL OR (v_t ->> 'since') IS NULL) THEN
      RAISE EXCEPTION 'monitoring_apply_arguments: a transition of the wrong shape'
        USING ERRCODE = '22023', DETAIL = 'monitoring_apply_arguments';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM jsonb_array_elements(_evaluations))
     <> (SELECT count(DISTINCT (value ->> 'detector', value ->> 'subject_edge_id', value ->> 'subject_device_id'))
           FROM jsonb_array_elements(_evaluations)) THEN
    RAISE EXCEPTION 'monitoring_apply_arguments: a condition named twice'
      USING ERRCODE = '22023', DETAIL = 'monitoring_apply_arguments';
  END IF;

  -- The lease first (20261209140000 header item 6).
  PERFORM public.fn_worker_lease_live(_worker, 'monitoring-evaluate', _run);

  SELECT c.org_id, m.name, m.timezone
    INTO v_org, v_name, v_zone
    FROM public.microgrids m
    JOIN public.communities c ON c.id = m.community_id
   WHERE m.id = _microgrid;
  IF v_org IS NULL THEN
    RETURN QUERY SELECT 'stale'::TEXT, 0, 0, 0, 0, 0;
    RETURN;
  END IF;

  IF NOT public.mgm_plugin_enabled_for_org(v_org, 'monitoring') THEN
    RETURN QUERY SELECT 'plugin_off'::TEXT, 0, 0, 0, 0, 0;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('monitoring-apply:' || _microgrid::TEXT, 0));

  v_turned_on := public.fn_monitoring_turned_on_at(v_org);
  IF v_turned_on IS DISTINCT FROM _turned_on_at
     OR _labels IS DISTINCT FROM jsonb_build_object('microgridName', v_name, 'timeZone', v_zone) THEN
    RETURN QUERY SELECT 'stale'::TEXT, 0, 0, 0, 0, 0;
    RETURN;
  END IF;

  -- The stale-state check, before anything is written: each named row
  -- locked, and compared with what the route read.
  FOR v_e IN SELECT value FROM jsonb_array_elements(_evaluations) LOOP
    v_edge := (v_e ->> 'subject_edge_id')::UUID;
    v_device := (v_e ->> 'subject_device_id')::UUID;
    SELECT * INTO v_state
      FROM public.monitoring_detector_state s
     WHERE s.microgrid_id = _microgrid
       AND s.detector = v_e ->> 'detector'
       AND s.subject_edge_id IS NOT DISTINCT FROM v_edge
       AND s.subject_device_id IS NOT DISTINCT FROM v_device
       FOR UPDATE;
    v_found := FOUND;
    IF v_found IS DISTINCT FROM (v_e ->> 'read_evaluated_at' IS NOT NULL)
       OR (v_found AND v_state.last_evaluated_at IS DISTINCT FROM (v_e ->> 'read_evaluated_at')::TIMESTAMPTZ) THEN
      RETURN QUERY SELECT 'stale'::TEXT, 0, 0, 0, 0, 0;
      RETURN;
    END IF;

    v_t := NULLIF(v_e -> 'transition', 'null'::JSONB);
    IF v_t IS NOT NULL THEN
      -- The open incident of this condition, other than one left from
      -- before the plugin was last turned on (resolved below).
      SELECT i.id INTO v_incident
        FROM public.monitoring_incidents i
       WHERE i.microgrid_id = _microgrid
         AND i.detector = v_e ->> 'detector'
         AND i.subject_edge_id IS NOT DISTINCT FROM v_edge
         AND i.subject_device_id IS NOT DISTINCT FROM v_device
         AND i.resolved_at IS NULL
         AND (v_turned_on IS NULL OR i.opened_at >= v_turned_on)
         FOR UPDATE;
      IF (v_t ->> 'kind' = 'opened' AND v_incident IS NOT NULL)
         OR (v_t ->> 'kind' <> 'opened' AND v_incident IS DISTINCT FROM (v_t ->> 'incident_id')::UUID) THEN
        RETURN QUERY SELECT 'stale'::TEXT, 0, 0, 0, 0, 0;
        RETURN;
      END IF;
    END IF;
  END LOOP;

  -- 20261209140000 header item 4e: incidents left open from before the
  -- plugin was last turned on end as unchecked, with no notice.
  IF v_turned_on IS NOT NULL THEN
    UPDATE public.monitoring_incidents i
       SET resolved_at = GREATEST(now(), i.opened_at, COALESCE(i.escalated_at, i.opened_at)),
           resolution = 'unchecked'
     WHERE i.microgrid_id = _microgrid
       AND i.resolved_at IS NULL
       AND i.opened_at < v_turned_on;
    GET DIAGNOSTICS v_unchecked = ROW_COUNT;
  END IF;

  v_notifying := public.mgm_plugin_enabled_for_org(v_org, 'notifying');

  FOR v_e IN SELECT value FROM jsonb_array_elements(_evaluations) LOOP
    v_edge := (v_e ->> 'subject_edge_id')::UUID;
    v_device := (v_e ->> 'subject_device_id')::UUID;
    v_s := v_e -> 'state';

    UPDATE public.monitoring_detector_state s
       SET open_depth = (v_s ->> 'open_depth')::SMALLINT,
           open_severity = v_s ->> 'open_severity',
           open_opened_at = (v_s ->> 'open_opened_at')::TIMESTAMPTZ,
           open_since = (v_s ->> 'open_since')::TIMESTAMPTZ,
           run_toward = v_s ->> 'run_toward',
           run_count = (v_s ->> 'run_count')::SMALLINT,
           run_depth = (v_s ->> 'run_depth')::SMALLINT,
           run_since = (v_s ->> 'run_since')::TIMESTAMPTZ,
           last_reading_at = (v_s ->> 'last_reading_at')::TIMESTAMPTZ,
           last_usable_at = (v_s ->> 'last_usable_at')::TIMESTAMPTZ,
           resolved_at = (v_s ->> 'resolved_at')::TIMESTAMPTZ,
           last_evaluated_at = GREATEST(now(), s.last_evaluated_at),
           last_attempt_at = GREATEST(now(), s.last_attempt_at)
     WHERE s.microgrid_id = _microgrid
       AND s.detector = v_e ->> 'detector'
       AND s.subject_edge_id IS NOT DISTINCT FROM v_edge
       AND s.subject_device_id IS NOT DISTINCT FROM v_device;
    IF NOT FOUND THEN
      INSERT INTO public.monitoring_detector_state (
        microgrid_id, detector, subject_edge_id, subject_device_id,
        open_depth, open_severity, open_opened_at, open_since,
        run_toward, run_count, run_depth, run_since,
        last_reading_at, last_usable_at, resolved_at,
        last_evaluated_at, last_attempt_at)
      VALUES (
        _microgrid, v_e ->> 'detector', v_edge, v_device,
        (v_s ->> 'open_depth')::SMALLINT, v_s ->> 'open_severity',
        (v_s ->> 'open_opened_at')::TIMESTAMPTZ, (v_s ->> 'open_since')::TIMESTAMPTZ,
        v_s ->> 'run_toward', (v_s ->> 'run_count')::SMALLINT,
        (v_s ->> 'run_depth')::SMALLINT, (v_s ->> 'run_since')::TIMESTAMPTZ,
        (v_s ->> 'last_reading_at')::TIMESTAMPTZ, (v_s ->> 'last_usable_at')::TIMESTAMPTZ,
        (v_s ->> 'resolved_at')::TIMESTAMPTZ,
        now(), now());
    END IF;

    v_t := NULLIF(v_e -> 'transition', 'null'::JSONB);
    CONTINUE WHEN v_t IS NULL;
    v_kind := v_t ->> 'kind';
    v_incident := (v_t ->> 'incident_id')::UUID;
    -- Header item 4: openings and resolutions are always handed over.
    v_hand_over := TRUE;

    IF v_kind = 'opened' THEN
      INSERT INTO public.monitoring_incidents (
        id, org_id, microgrid_id, detector, subject_edge_id, subject_device_id,
        severity, started_at, opened_at, facts)
      VALUES (
        v_incident, v_org, _microgrid, v_e ->> 'detector', v_edge, v_device,
        v_t ->> 'severity', (v_t ->> 'since')::TIMESTAMPTZ, (v_t ->> 'at')::TIMESTAMPTZ, v_t -> 'facts');
      v_opened := v_opened + 1;
    ELSIF v_kind = 'escalated' THEN
      -- The severity it held before, under the FOR UPDATE the stale check
      -- above took on this incident. An escalation at the same severity (a
      -- further warn level) updates the incident and is not mailed
      -- (header item 4).
      SELECT i.severity INTO v_previous_severity
        FROM public.monitoring_incidents i
       WHERE i.id = v_incident;
      UPDATE public.monitoring_incidents
         SET severity = v_t ->> 'severity',
             escalated_at = (v_t ->> 'at')::TIMESTAMPTZ,
             facts = v_t -> 'facts'
       WHERE id = v_incident;
      v_escalated := v_escalated + 1;
      v_hand_over := (v_t ->> 'severity') IS DISTINCT FROM v_previous_severity;
    ELSE
      UPDATE public.monitoring_incidents
         SET resolved_at = (v_t ->> 'at')::TIMESTAMPTZ,
             resolution = 'recovered',
             facts = v_t -> 'facts'
       WHERE id = v_incident;
      v_resolved := v_resolved + 1;
    END IF;

    -- RFC § 5.3: the hand-over, in this transaction, only while Notifying
    -- is on. fn_notifying_enqueue asks again and answers 'skipped' if it
    -- went off since; anything else it refuses rolls this microgrid back.
    -- The dedupe key '<incident>:<event>' is used at most once per event of
    -- an incident: an escalation is handed over only when it raises the
    -- severity, which happens at most once (header item 4; key it by its
    -- severity if a third severity, or a falling one, ever comes).
    IF v_notifying AND v_hand_over THEN
      SELECT * INTO v_enqueued
        FROM public.fn_notifying_enqueue(
          _worker, v_org, 'monitoring.incident', v_kind, v_t ->> 'severity', v_incident,
          v_incident::TEXT || ':' || v_kind, v_t -> 'notice_facts',
          jsonb_build_object('microgridName', v_name, 'timeZone', v_zone));
      IF v_enqueued.disposition IN ('stored', 'existing') THEN
        v_notices := v_notices + 1;
      END IF;
    END IF;
  END LOOP;

  -- 20261209140000 header item 4c: this microgrid was attempted now, state
  -- rows or not. Its attempts row is locked last here, after the state rows
  -- above; fn_monitoring_mark_attempt takes the two the other way round (see
  -- the comment there).
  INSERT INTO public.monitoring_microgrid_attempts AS a (microgrid_id, last_attempt_at)
  VALUES (_microgrid, now())
  ON CONFLICT (microgrid_id) DO UPDATE SET last_attempt_at = GREATEST(now(), a.last_attempt_at);

  RETURN QUERY SELECT 'applied'::TEXT, v_opened, v_escalated, v_resolved, v_unchecked, v_notices;
END;
$$;

-- 20261209140000 header item 5: the job's route calls it with the service
-- role, and no person or client may (an exception to the definer
-- convention, as the lease functions are).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_apply(UUID, UUID, UUID, TIMESTAMPTZ, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_monitoring_apply(UUID, UUID, UUID, TIMESTAMPTZ, JSONB, JSONB) TO service_role;

-- ── 1d. fn_monitoring_coverage ──────────────────────────────────────────
-- Header item 7. One row per detector with a state row on the microgrid
-- (since Monitoring was last turned on), counts and times only:
--   subjects         the subjects it holds state for (1 for a site check)
--   usable           those with a usable reading since then
--   last_reading_at  the latest reading judged, usable or not
--   last_usable_at   the latest usable reading, NULL when none
-- Refusals: monitoring_unauthenticated, monitoring_arguments,
-- monitoring_forbidden. It asks no plugin.
CREATE OR REPLACE FUNCTION public.fn_monitoring_coverage(_microgrid_id UUID)
RETURNS TABLE (
  detector TEXT,
  subjects INTEGER,
  usable INTEGER,
  last_reading_at TIMESTAMPTZ,
  last_usable_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org UUID;
  v_on TIMESTAMPTZ;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'monitoring_unauthenticated: sign in to read what Monitoring has read'
      USING ERRCODE = '42501', DETAIL = 'monitoring_unauthenticated';
  END IF;

  IF _microgrid_id IS NULL THEN
    RAISE EXCEPTION 'monitoring_arguments: a microgrid'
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

  -- NULL when Monitoring was never turned on through fn_mgm_set_plugin_enabled.
  v_on := public.fn_monitoring_turned_on_at(v_org);

  RETURN QUERY
  SELECT s.detector,
         count(*)::INTEGER,
         count(*) FILTER (WHERE s.last_usable_at IS NOT NULL AND (v_on IS NULL OR s.last_usable_at >= v_on))::INTEGER,
         max(s.last_reading_at) FILTER (WHERE v_on IS NULL OR s.last_reading_at >= v_on),
         max(s.last_usable_at) FILTER (WHERE v_on IS NULL OR s.last_usable_at >= v_on)
    FROM public.monitoring_detector_state s
   WHERE s.microgrid_id = _microgrid_id
     AND (v_on IS NULL OR s.last_evaluated_at >= v_on)
   GROUP BY s.detector
   ORDER BY s.detector;
END;
$$;

-- Header item 5: decided by auth.uid(), which the service role does not
-- carry, so authenticated alone (the operations functions' exception to the
-- definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_coverage(UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_monitoring_coverage(UUID) TO authenticated;
