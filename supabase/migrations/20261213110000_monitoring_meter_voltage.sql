-- Monitoring's meter voltage rule (#474, MON 7b; RFC #454 § 4.1, § 4.2,
-- § 4.4, § 5.3, § 5.4; ADR-011 decisions 2 and 10).
--
--  1. What this changes, and nothing else (no new table, column, policy or
--     grant on a table):
--     a. the three detector CHECKs (monitoring_rules_detector_known,
--        monitoring_detector_state_detector_known,
--        monitoring_incidents_detector_known) are dropped and added again
--        with 'meter-voltage' beside 20261213100000's four;
--     b. fn_monitoring_rule_params_error and fn_monitoring_incident_facts_error
--        are re-issued with meter-voltage's parameter and fact shapes (item
--        3), everything else as 20261213100000 has them;
--     c. one new CHECK, monitoring_incidents_meter_voltage_subject, which
--        tells the summary incident from a meter's (item 3a);
--     d. fn_monitoring_apply is re-issued with the same signature and two
--        changes: a meter's transition hands no notice over and must say so
--        (item 4), and the cap on evaluations rises from 64 to 256 (item
--        5). Everything else, 20261213100000's escalation rule included, is
--        as it was.
--     src/lib/monitoring/__tests__/sql-mirror.test.ts reads the three CHECKs,
--     both check functions and apply's cap from the newest migration that
--     defines them and fails while they and the TypeScript differ.
--
--  2. Only a widening, and one CHECK no stored row can fail: every list here
--     names what 20261213100000 named and more, and no meter-voltage row
--     exists before this migration, so the new CHECK holds for every stored
--     incident. ADD CONSTRAINT validates the existing rows under a brief
--     exclusive lock on each table, which are small. Each list is still
--     written ARRAY[...]::TEXT[], the shape sql-mirror.test.ts parses.
--
--  3. meter-voltage's shapes, the SQL mirror of
--     src/lib/monitoring/detectors/meter-voltage.ts (checkParams and facts):
--       params   confirmations, quietMinutes as every detector
--                warnV      1 to 400, need not be whole
--                criticalV  1 to 400, below warnV (criticalV:order)
--                restoreV   1 to 400, above warnV (restoreV:order)
--                then criticalV at or under 20 V, METER_PLAUSIBLE_V's floor
--                (criticalV:cannot_fire): every reading under 20 V is no
--                reading, so such a level could never be crossed.
--       facts, a meter's own incident:
--                opened, escalated  levelV, readings, voltageV
--                resolved           durationMs, readings, restoreV, voltageV
--       facts, the summary (the site subject, the one that mails):
--                opened, escalated  levelV, meters, readings, voltageV
--                                   (or without voltageV)
--                resolved           durationMs, meters, metersSilent,
--                                   readings, restoreV
--       voltageV 0 to 500 (a meter's voltage read; for the summary the
--       lowest read below the level on that check among the meters it
--       counts, absent when none of them read below it, since a counted
--       meter need only have read within ten minutes and an open one may
--       read back above the level; the detector reads 20 to 500 V only),
--       levelV 2 to 1000
--       (warnV or criticalV, which checkParams keeps above 20), restoreV 1 to
--       400, meters whole, 1 to 200 (SITE_NOW_METERS_MAX: the meters low at
--       the level reported, or, on the summary's resolution, the meters read
--       on the reading that resolved it), metersSilent whole, 0 to 200 (on
--       the summary's resolution, the low meters that stopped reporting
--       before they recovered, whose own incidents stay open).
--     monitoring_records.test.ts runs a table of params through both sides
--     and plays the detector's transitions through the facts function.
--
-- 3a. monitoring_incidents_meter_voltage_subject: a meter voltage incident is
--     about the site or a meter, never a gateway, and its facts name a count
--     (`meters`) exactly when it is the site's, the summary. So a summary
--     can never be stored with a meter's facts, nor a meter's incident with
--     a count. Both of the summary's fact shapes hold `meters`, its
--     resolution's included, so the CHECK holds when apply overwrites its
--     facts on resolving it (monitoring_evaluate.test.ts resolves one).
--
--  4. A meter's condition never hands a notice over (decision 10: a notice
--     names no meter; only the summary mails, with a count and a link). An
--     evaluation whose subject_device_id is set must carry its transition's
--     notice_facts as JSON null, and any other evaluation's transition its
--     notice's facts as an object, as before; anything else is refused
--     (22023, monitoring_apply_arguments) and the microgrid is written
--     nothing. The hand-over skips a meter's transition whatever its kind.
--     The summary's notices are 20261213100000's: opened and resolved, and
--     escalated only when its severity rises, so a sag across every meter of
--     a site mails at most three notices per subscriber per quiet period
--     (opened, critical, resolved), and the summary's same-severity
--     escalations (more meters low) update the incident in MGM only.
--     If a detector other than meter-voltage comes to judge devices, decide
--     its notices before it ships: this refuses a notice about any device.
--
--  5. The cap on evaluations, 256: the site and gateway subjects of every
--     detector (gateway-offline's site and gateways, grid-outage, the two
--     battery detectors and the meter voltage summary) and up to 200 meters
--     (SITE_NOW_METERS_MAX in src/lib/metering/types.ts), with room for a
--     few dozen gateways. planEvaluation (src/lib/monitoring/evaluate.ts,
--     APPLY_EVALUATIONS_MAX) keeps a microgrid within it: it never carries a
--     meter no longer covered whose condition is closed, never leaves out a
--     subject that is not a meter, and fills what is left with meters, open
--     ones first. Before, 64 would have refused a site with about 55 meters
--     on every check, and with it every detector of that microgrid. If
--     SITE_NOW_METERS_MAX or a site's gateways grow past this, raise both.
--     The load it allows: up to about 200 state-row writes per microgrid
--     each check (every two minutes), in apply's one transaction.
--
--  6. Grants: as before. The check functions are executable by no API role
--     (20261209110000 header item 3); fn_monitoring_apply by service_role
--     alone (20261209140000 header item 5). Both are re-stated below.
--     Nothing is granted to mgm_agent.
--
--  7. Rollback: drop monitoring_incidents_meter_voltage_subject, and re-issue
--     the three CHECKs, both check functions and fn_monitoring_apply as
--     20261213100000 defines them, after deleting the meter-voltage rows of
--     the three tables (the narrower CHECKs refuse them).
--
-- Idempotent: DROP CONSTRAINT IF EXISTS before each ADD, CREATE OR REPLACE,
-- and grants that converge.

-- ── 1a. The detector CHECKs ─────────────────────────────────────────────
ALTER TABLE public.monitoring_rules
  DROP CONSTRAINT IF EXISTS monitoring_rules_detector_known,
  ADD CONSTRAINT monitoring_rules_detector_known CHECK (detector = ANY (ARRAY['battery-charge', 'battery-voltage', 'gateway-offline', 'grid-outage', 'meter-voltage']::TEXT[]));
ALTER TABLE public.monitoring_detector_state
  DROP CONSTRAINT IF EXISTS monitoring_detector_state_detector_known,
  ADD CONSTRAINT monitoring_detector_state_detector_known CHECK (detector = ANY (ARRAY['battery-charge', 'battery-voltage', 'gateway-offline', 'grid-outage', 'meter-voltage']::TEXT[]));
ALTER TABLE public.monitoring_incidents
  DROP CONSTRAINT IF EXISTS monitoring_incidents_detector_known,
  ADD CONSTRAINT monitoring_incidents_detector_known CHECK (detector = ANY (ARRAY['battery-charge', 'battery-voltage', 'gateway-offline', 'grid-outage', 'meter-voltage']::TEXT[]));

-- ── 1b. The check functions ─────────────────────────────────────────────
-- A rule's params against its detector's parameter schema: as
-- 20261213100000 has it, and meter-voltage (header item 3):
--   meter-voltage   warnV          1 to 400
--                   criticalV      1 to 400, below warnV, above 20
--                   restoreV       1 to 400, above warnV
-- in checkParams' order. If a detector's checkParams changes, change this
-- with it; monitoring_records.test.ts fails until both agree.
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
    WHEN 'meter-voltage' THEN ARRAY['confirmations', 'quietMinutes', 'warnV', 'criticalV', 'restoreV']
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

  IF _detector = 'meter-voltage' THEN
    v_problem := public.fn_monitoring_number_problem(_params, 'warnV', 1, 400, FALSE);
    IF v_problem IS NOT NULL THEN RETURN 'warnV:' || v_problem; END IF;
    v_problem := public.fn_monitoring_number_problem(_params, 'criticalV', 1, 400, FALSE);
    IF v_problem IS NOT NULL THEN RETURN 'criticalV:' || v_problem; END IF;
    v_problem := public.fn_monitoring_number_problem(_params, 'restoreV', 1, 400, FALSE);
    IF v_problem IS NOT NULL THEN RETURN 'restoreV:' || v_problem; END IF;
    IF (_params ->> 'criticalV')::NUMERIC >= (_params ->> 'warnV')::NUMERIC THEN
      RETURN 'criticalV:order';
    END IF;
    IF (_params ->> 'restoreV')::NUMERIC <= (_params ->> 'warnV')::NUMERIC THEN
      RETURN 'restoreV:order';
    END IF;
    -- METER_PLAUSIBLE_V's floor: a reading under 20 V is no reading.
    IF (_params ->> 'criticalV')::NUMERIC <= 20 THEN
      RETURN 'criticalV:cannot_fire';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

-- An incident's facts against the closed shapes its detector's transitions
-- produce: as 20261213100000 has them, and meter-voltage's (header item 3):
--   meter-voltage    a meter   opened    levelV, readings, voltageV (escalated alike)
--                              resolved  durationMs, readings, restoreV, voltageV
--                    summary   opened    levelV, meters, readings, voltageV (escalated alike;
--                                        voltageV absent when no meter counted read below the level on the check)
--                              resolved  durationMs, meters, metersSilent, readings, restoreV
-- meters is whole, 1 to 200, and metersSilent whole, 0 to 200. If a detector's facts change, change this with
-- it; monitoring_records.test.ts fails until both agree.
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
  IF _detector IS NULL OR _detector NOT IN ('battery-charge', 'battery-voltage', 'gateway-offline', 'grid-outage', 'meter-voltage') THEN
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
    OR (_detector = 'meter-voltage' AND v_keys IN (ARRAY['levelV', 'readings', 'voltageV'],
                                                   ARRAY['durationMs', 'readings', 'restoreV', 'voltageV'],
                                                   ARRAY['levelV', 'meters', 'readings', 'voltageV'],
                                                   ARRAY['levelV', 'meters', 'readings'],
                                                   ARRAY['durationMs', 'meters', 'metersSilent', 'readings', 'restoreV']))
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
      WHEN 'meters'     THEN public.fn_monitoring_number_problem(_facts, v_field, 1, 200, TRUE)
      WHEN 'metersSilent' THEN public.fn_monitoring_number_problem(_facts, v_field, 0, 200, TRUE)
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

-- ── 1c. The summary and a meter's incident told apart ───────────────────
-- Header item 3a.
ALTER TABLE public.monitoring_incidents
  DROP CONSTRAINT IF EXISTS monitoring_incidents_meter_voltage_subject,
  ADD CONSTRAINT monitoring_incidents_meter_voltage_subject CHECK (
    detector <> 'meter-voltage'
    OR (subject_edge_id IS NULL AND (subject_device_id IS NULL) = (facts ? 'meters')));

-- ── 1d. fn_monitoring_apply: no notice for a meter, and room for 200 ────
-- Header items 4 and 5. As 20261213100000 defines it, but for the cap,
-- v_meter in the shape check and the hand-over's start from the subject.
-- The arguments are as 20261209140000 describes them, a meter's
-- transition carrying "notice_facts": null.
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
  v_meter BOOLEAN;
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
     OR jsonb_array_length(_evaluations) > 256 THEN
    RAISE EXCEPTION 'monitoring_apply_arguments: a worker, a run, a microgrid, labels and at most 256 evaluations'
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
    -- Header item 4: a meter's transition carries notice_facts JSON null
    -- and hands no notice over; every other carries its notice's facts.
    v_meter := (v_e ->> 'subject_device_id') IS NOT NULL;
    IF v_t IS NOT NULL AND (
         (v_t ->> 'kind') IS NULL OR (v_t ->> 'kind') NOT IN ('opened', 'escalated', 'resolved')
         OR (v_t ->> 'severity') IS NULL OR (v_t ->> 'severity') NOT IN ('warn', 'critical')
         OR (v_t ->> 'incident_id') IS NULL
         OR jsonb_typeof(v_t -> 'facts') IS DISTINCT FROM 'object'
         OR (v_meter AND jsonb_typeof(v_t -> 'notice_facts') IS DISTINCT FROM 'null')
         OR (NOT v_meter AND (
               jsonb_typeof(v_t -> 'notice_facts') IS DISTINCT FROM 'object'
               OR (v_t -> 'notice_facts' ->> 'incidentId') IS DISTINCT FROM (v_t ->> 'incident_id')
               OR (v_t -> 'notice_facts' ->> 'microgridId') IS DISTINCT FROM _microgrid::TEXT))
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
    -- 20261213100000 header item 4: openings and resolutions are always
    -- handed over, but a meter's never is (this header item 4).
    v_hand_over := v_device IS NULL;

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
      -- further warn level, more meters low under a summary) updates the
      -- incident and is not mailed (20261213100000 header item 4).
      SELECT i.severity INTO v_previous_severity
        FROM public.monitoring_incidents i
       WHERE i.id = v_incident;
      UPDATE public.monitoring_incidents
         SET severity = v_t ->> 'severity',
             escalated_at = (v_t ->> 'at')::TIMESTAMPTZ,
             facts = v_t -> 'facts'
       WHERE id = v_incident;
      v_escalated := v_escalated + 1;
      v_hand_over := v_hand_over AND (v_t ->> 'severity') IS DISTINCT FROM v_previous_severity;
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
    -- severity, which happens at most once (20261213100000 header item 4;
    -- key it by its severity if a third severity, or a falling one, ever
    -- comes), and a meter's transition is never handed over (this header
    -- item 4).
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
