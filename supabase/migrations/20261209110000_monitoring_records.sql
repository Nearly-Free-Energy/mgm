-- Monitoring's plugin and records (#471, MON 4; RFC #454 § 3.1, § 3.3, § 4.3,
-- § 4.4, § 4.9, decision 1; ADR-011 decision 1 and "The design these
-- decisions rest on").
--
--  1. What this adds: 'monitoring' joins the plugin names and the plugins
--     that are off without a state row (section 1); three tables,
--     public.monitoring_rules (one row per microgrid and detector),
--     public.monitoring_detector_state (what a detector keeps between checks)
--     and public.monitoring_incidents (each condition a detector confirmed);
--     their check functions and guard triggers; the person-facing functions
--     fn_monitoring_set_rule and fn_monitoring_health. Nothing else: the
--     monitoring-evaluate worker, fn_monitoring_apply (which writes the state
--     and the incidents and hands notices to Notifying),
--     fn_monitoring_mark_attempt and the incidents' retention pass are MON 5
--     (#472); the views, watchers, action and pages are MON 6 (#473); the
--     battery detectors' rules are MON 7 (#474).
--
--  2. Detectors. The detector CHECKs on all three tables
--     (monitoring_rules_detector_known, monitoring_detector_state_detector_known,
--     monitoring_incidents_detector_known) list 'gateway-offline' and
--     'grid-outage', the two detectors whose rules suit any site and so have
--     defaults (RFC § 4.4). The TypeScript registry
--     (src/lib/monitoring/registry.ts) also holds 'battery-charge' and
--     'battery-voltage', which have no default levels; they are not listed
--     here yet, because their parameter and fact shapes are MON 7's to
--     settle with their rules (#474, and #456's review notes 2 and 6, which
--     may change what a battery rule holds and how its incident escalates).
--     A shape written now would be one MON 7 must replace, and a rule saved
--     under it would have to be migrated. So a battery rule is refused with
--     monitoring_detector_unknown until MON 7's migration re-issues the three
--     CHECKs and both check functions with them, in the same commit as its
--     entry leaves PENDING_SQL_DETECTORS in
--     src/lib/monitoring/__tests__/sql-mirror.test.ts, which fails while the
--     registry and this list differ in any other way. Each list is written
--     ARRAY[...]::TEXT[]; that test parses that shape.
--
--  3. Check functions. fn_monitoring_rule_params_error(detector, params)
--     holds a rule's params to the detector's parameter schema, the SQL
--     mirror of each detector's checkParams (src/lib/monitoring/detectors/):
--     exactly the detector's fields, each a JSON number in its range (a whole
--     number where the detector requires one), the confirmations between 2
--     and 10 (RFC § 4.4), and the restore level above the floor. It answers
--     NULL or the first problem as '<field>:<problem>', with checkParams'
--     problem words ('detector:unknown' for a detector it does not know).
--     It also refuses params over 1 KiB of text ('params:too_large'), which
--     checkParams does not judge (the route's body limit does).
--     monitoring_records.test.ts runs a table of params through both and
--     fails while they disagree on any accept or refuse, or while SQL names a
--     problem checkParams does not (too_large aside). fn_monitoring_incident_facts_error(detector, facts) holds an
--     incident's facts to the closed shapes the detector's transitions
--     produce (step.ts and each detector's `facts`): exactly the keys of one
--     transition kind, each a JSON number in its range, numbers only, no free
--     text, at most 512 bytes. The same test plays each detector over
--     synthetic readings and fails while a transition's facts are refused,
--     and sql-mirror.test.ts fails while either function's detectors and the
--     CHECKs' differ.
--     Both are SECURITY INVOKER, IMMUTABLE and executable by no API role.
--     They back CHECK constraints, and a CHECK is judged whenever its row is
--     written, an UPDATE included (the cascade that sets
--     monitoring_rules.updated_by to NULL when a person is deleted is one), so
--     a later migration may widen them (MON 7 adds detectors) but must not
--     narrow what a stored row holds without rewriting those rows first. A
--     CHECK runs with the writer's privileges; every writer is the owner
--     (the definer functions, the cascades, a restore), so that holds. If an
--     API role is ever granted a write here, revisit (item 5 forbids it).
--
--  4. Who reads what. monitoring_rules and monitoring_incidents each have
--     one FOR SELECT ... TO authenticated policy through
--     user_can_access_microgrid(microgrid_id), as the operations tables are
--     read (20261126190000), so the rules and incidents views (MON 6) read
--     with the person's own client. monitoring_detector_state has row
--     security on and no policy: only the worker's functions (MON 5) read
--     and write it. No tenant policy: user_can_access_microgrid answers
--     false for a tenant row. No policy or grant for anon or mgm_agent: a
--     grant to mgm_agent comes with the pull request that needs it (ADR-008
--     decision 7), and no view here is marked for an assistant (RFC § 7.1).
--     No helper body changes; user_can_access_microgrid and
--     user_can_access_org are called, not edited.
--
--  5. Privileges. Every table privilege is revoked from PUBLIC, anon,
--     authenticated and service_role on all three tables; authenticated gets
--     SELECT on monitoring_rules and monitoring_incidents back, under their
--     policies. No API role writes any of them: a rule changes only through
--     fn_monitoring_set_rule, and the state and incidents only through MON
--     5's worker functions, each SECURITY DEFINER and writing as the owner.
--     The service role holds nothing here either: MON 5's worker reads what
--     it needs through its own lease-checked functions (RFC § 4.3). The
--     billing triggers and audit functions trust every role but
--     authenticated and anon (RFC #398 § 3), so never grant a write here to
--     another role. A later GRANT ... ON ALL TABLES IN SCHEMA public would
--     give the writes back; if one is ever written, revoke them on these
--     three tables again in the same migration. monitoring_records.test.ts
--     pins the privileges.
--
--  6. The person-facing functions (fn_monitoring_set_rule,
--     fn_monitoring_health) decide their caller by auth.uid(), which the
--     service role does not carry, so, as the operations functions do, they
--     REVOKE EXECUTE ... FROM PUBLIC, anon, service_role and grant
--     authenticated alone (RFC § 4.4, ADR-011 "Person-facing functions";
--     CLAUDE.md lists that exception). Order of checks: a signed-in caller
--     (monitoring_unauthenticated), the arguments (monitoring_arguments),
--     access (monitoring_forbidden: user_can_access_microgrid for the rule,
--     user_can_access_org for the health read; an unknown microgrid gets the
--     same answer as one the caller may not access), then, for the rule
--     only, mgm_plugin_enabled_for_org(<the microgrid's organization>,
--     'monitoring') (monitoring_disabled), the detector
--     (monitoring_detector_unknown) and its params
--     (monitoring_params_invalid, with '<field>:<problem>' as HINT). A
--     caller without access is refused before the plugin is asked, so they
--     learn nothing about the organization (the 20261126190000 order). The
--     health read asks no plugin: it is read while Monitoring is off, as
--     stored incidents are. Each refusal raises with its code as DETAIL.
--
--  7. A missing rule. No rule row is written when the plugin is turned on.
--     A microgrid with no row for a detector that has defaults (both listed
--     here) is checked with those defaults (RFC § 4.4: on when the plugin is
--     on); one with no row for a detector with no defaults (the battery
--     detectors, MON 7) is not checked. That is MON 5's reading of this
--     table, with the defaults taken from the detector registry, so they are
--     written once, in TypeScript. A row with enabled false turns a detector
--     off for its microgrid.
--
--  8. A rule records who changed it last and when (updated_by, updated_at;
--     RFC § 4.4, § 5.4): one row per microgrid and detector, overwritten by
--     each change, with no history table. updated_by goes NULL when that
--     person is deleted (ON DELETE SET NULL), which the guard allows.
--
--  9. State. One row per microgrid, detector and subject, unique NULLS NOT
--     DISTINCT, so a site-level subject (both subject columns NULL) has one
--     row. Its columns hold a detector's DetectorState (src/lib/monitoring/
--     types.ts) as typed columns rather than JSON: the open incident's depth,
--     severity, opening and start; the run toward the next change (its
--     direction, count, depth and start); the last reading, the last usable
--     reading and the last resolve; and the times of the last evaluation
--     (last_evaluated_at, which fn_monitoring_apply compares to skip a
--     microgrid whose state changed since it was read, RFC § 4.3) and of the
--     last attempt (last_attempt_at, which orders the microgrids a run takes,
--     § 5.1). CHECKs keep the open and run groups whole or empty.
--
-- 10. Incidents. The columns of RFC § 4.3 (id, org_id, microgrid_id,
--     detector, subject_edge_id, subject_device_id, severity, opened_at,
--     resolved_at, resolution, facts) and two more: started_at, when the
--     condition began (the first reading of the run that confirmed it, the
--     transition's `since`), which is what "since when" means on the
--     incident's page (decision 9) and what an outage's length is measured
--     from; and escalated_at, the time of the last escalation. severity is
--     'warn' or 'critical', the detectors' Severity (no detector opens an
--     'info' incident). resolution is 'recovered' or 'unchecked' (§ 4.9),
--     set exactly when resolved_at is. facts are the facts of the incident's
--     latest transition (item 3).
--
-- 11. The open incident: a partial unique index NULLS NOT DISTINCT on
--     (microgrid_id, detector, subject_edge_id, subject_device_id) WHERE
--     resolved_at IS NULL, so a repeated run cannot open a second incident
--     for one condition, site-level ones included (a plain unique index would
--     treat the NULL subjects as distinct and allow any number).
--
-- 12. Subjects. subject_edge_id (a gateway, an edges row) or
--     subject_device_id (a meter or other device), at most one (a CHECK),
--     both NULL for a site-level condition, each ON DELETE CASCADE on the
--     state and the incidents, so a condition goes with its subject. A
--     BEFORE INSERT trigger refuses a subject that is not on the row's
--     microgrid (monitoring_subject_elsewhere), and, for an incident, an
--     org_id that is not the microgrid's organization
--     (monitoring_org_mismatch), whoever writes. Edges and devices do not
--     move between microgrids through MGM today; if they come to, revisit
--     what happens to a moved subject's state and incidents.
--
-- 13. Guards (SECURITY INVOKER, exempting no role, EXECUTE revoked from
--     every API role, plain BEFORE UPDATE comparing each column literally
--     with IS DISTINCT FROM; the 20261126190000 item 16 reasoning): a rule's
--     microgrid, detector and creation are fixed, and its change time never
--     goes back; a state row's microgrid, detector and
--     subject are fixed, and its evaluation and attempt times never go back;
--     an incident's identity, subject, start and opening are fixed, and it
--     changes only by escalation (escalated_at moves forward, severity may
--     rise from warn to critical and never falls, facts may change) or by
--     resolution (resolved_at and resolution set once, facts may change),
--     and a resolved incident never changes. monitoring_records.test.ts pins
--     each table's columns and checks that each guard's body compares every
--     one, so a column added to a table but not to its guard fails it.
--
-- 14. Organizations, microgrids and people: deleting an organization or a
--     microgrid deletes its rules, state and incidents by ON DELETE CASCADE,
--     which runs as the tables' owner. An incident and a state row record no
--     person (RFC § 5.4).
--
-- 15. Realtime: no table here joins supabase_realtime (agent_role.test.ts
--     fails if one does) until what mgm_agent may receive is decided (#268).
--
-- 16. Restore: the replica-mode load of data.sql fires no trigger, so the
--     guards do not refuse restored rows; CHECK constraints, and with them
--     the check functions, still apply.
--
-- 17. Running release: the release before this one bundles no Monitoring
--     plugin and never asks about it. Until this file runs,
--     mgm_plugin_enabled_for_org answers TRUE for a name it does not list,
--     so nothing may rely on Monitoring being off before it: the release that
--     bundles the plugin ships with this migration. No row is written by it,
--     so no cutover.
--
-- 18. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_monitoring_health(UUID);
--       DROP FUNCTION IF EXISTS public.fn_monitoring_set_rule(UUID, TEXT, BOOLEAN, JSONB);
--       DROP TABLE IF EXISTS public.monitoring_incidents, public.monitoring_detector_state, public.monitoring_rules;
--       DROP FUNCTION IF EXISTS public.fn_monitoring_rules_guard_update();
--       DROP FUNCTION IF EXISTS public.fn_monitoring_detector_state_guard_update();
--       DROP FUNCTION IF EXISTS public.fn_monitoring_incidents_guard_update();
--       DROP FUNCTION IF EXISTS public.fn_monitoring_detector_state_guard_insert();
--       DROP FUNCTION IF EXISTS public.fn_monitoring_incidents_guard_insert();
--       DROP FUNCTION IF EXISTS public.fn_monitoring_subject_on_microgrid(UUID, UUID, UUID);
--       DROP FUNCTION IF EXISTS public.fn_monitoring_incident_facts_error(TEXT, JSONB);
--       DROP FUNCTION IF EXISTS public.fn_monitoring_rule_params_error(TEXT, JSONB);
--       DROP FUNCTION IF EXISTS public.fn_monitoring_number_problem(JSONB, TEXT, NUMERIC, NUMERIC, BOOLEAN);
--     then re-issue the plugin lists of 20261208150000 without
--     'monitoring', and remove the Monitoring entry from
--     src/lib/plugins/bundled.ts.
--
-- Idempotent: CREATE ... IF NOT EXISTS, DROP ... IF EXISTS, CREATE OR
-- REPLACE and DROP POLICY IF EXISTS before each CREATE POLICY, so a re-run
-- converges on the same state.

-- ── 1. The plugin name, off without a row ───────────────────────────────
--
-- The CHECKs and fn_mgm_set_plugin_enabled of 20261208150000 (their latest
-- definition) with 'monitoring' added; fn_mgm_set_plugin_enabled keeps its
-- body, its access check (user_can_access_org, so a tenant cannot switch it)
-- and its grants. src/lib/plugins/__tests__/default-off-plugins.test.ts
-- reads the newest migration's lists and fails while they and the catalog
-- differ.

ALTER TABLE public.mgm_plugins
  DROP CONSTRAINT IF EXISTS mgm_plugins_name_known;
ALTER TABLE public.mgm_plugins
  ADD CONSTRAINT mgm_plugins_name_known CHECK (
    plugin_name IN (
      'organization-directory',
      'community-management',
      'metering',
      'billing',
      'payments',
      'pesapal',
      'tenant-app',
      'operations',
      'assistant',
      'notifying',
      'monitoring'
    )
  );

ALTER TABLE public.mgm_plugin_audit_log
  DROP CONSTRAINT IF EXISTS mgm_plugin_audit_log_plugin_known;
ALTER TABLE public.mgm_plugin_audit_log
  ADD CONSTRAINT mgm_plugin_audit_log_plugin_known CHECK (
    plugin_name IN (
      'organization-directory',
      'community-management',
      'metering',
      'billing',
      'payments',
      'pesapal',
      'tenant-app',
      'operations',
      'assistant',
      'notifying',
      'monitoring'
    )
  );

CREATE OR REPLACE FUNCTION public.fn_mgm_set_plugin_enabled(
  _org_id UUID,
  _plugin_name TEXT,
  _plugin_version TEXT,
  _enabled BOOLEAN
)
RETURNS mgm_plugins
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_previous BOOLEAN;
  v_row mgm_plugins%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'Not authorized to change plugins for this organization'
      USING ERRCODE = '42501';
  END IF;

  IF _plugin_name NOT IN ('organization-directory', 'community-management', 'metering', 'billing', 'payments', 'pesapal', 'tenant-app', 'operations', 'assistant', 'notifying', 'monitoring') THEN
    RAISE EXCEPTION 'Unknown plugin: %', _plugin_name
      USING ERRCODE = 'P0001';
  END IF;

  IF _plugin_version IS NULL OR btrim(_plugin_version) = '' THEN
    RAISE EXCEPTION 'Plugin version is required'
      USING ERRCODE = 'P0001';
  END IF;

  IF _plugin_name = 'organization-directory' AND NOT _enabled THEN
    RAISE EXCEPTION 'organization-directory cannot be disabled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT enabled INTO v_previous
  FROM mgm_plugins
  WHERE org_id = _org_id
    AND plugin_name = _plugin_name;

  INSERT INTO mgm_plugins (org_id, plugin_name, version, enabled)
  VALUES (_org_id, _plugin_name, btrim(_plugin_version), _enabled)
  ON CONFLICT (org_id, plugin_name)
  DO UPDATE SET
    version = EXCLUDED.version,
    enabled = EXCLUDED.enabled,
    updated_at = now()
  RETURNING * INTO v_row;

  INSERT INTO mgm_plugin_audit_log (
    org_id,
    plugin_name,
    action,
    previous_enabled,
    new_enabled,
    actor_user_id
  )
  VALUES (
    _org_id,
    _plugin_name,
    CASE WHEN _enabled THEN 'enabled' ELSE 'disabled' END,
    v_previous,
    _enabled,
    auth.uid()
  );

  RETURN v_row;
END;
$$;

-- The SECURITY DEFINER convention (CLAUDE.md), as in 20261208150000.
REVOKE EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;

-- The function of 20261208150000 with 'monitoring' added to the NOT IN list:
-- Monitoring makes MGM read an organization's backend on a schedule, so a
-- missing row must not do that for every organization (RFC § 3.3). The
-- names in that list must be exactly the catalog's plugins with
-- `defaultEnabled: false` in src/lib/plugins/bundled.ts, today tenant-app,
-- operations, assistant, notifying and monitoring. The newest migration that
-- re-issues this function wins, so a later one that adds a default-off
-- plugin must carry these five names too. It still answers any signed-in
-- caller about any organization, with no access check, as 20261118140000 §
-- 2 sets out; CREATE OR REPLACE keeps the EXECUTE 20261126160000 gives
-- mgm_agent.

CREATE OR REPLACE FUNCTION public.mgm_plugin_enabled_for_org(_org_id UUID, _plugin_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (
      SELECT enabled
      FROM mgm_plugins
      WHERE org_id = _org_id
        AND plugin_name = _plugin_name
    ),
    _plugin_name NOT IN ('tenant-app', 'operations', 'assistant', 'notifying', 'monitoring')
  );
$$;

REVOKE EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) TO authenticated, service_role;

COMMENT ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) IS
  'Whether a plugin is on for an organization; a missing row answers the plugin''s default (tenant-app, operations, assistant, notifying and monitoring off, every other plugin on). Answers any signed-in caller about any organization id, with no access check: tenant-only accounts, which hold no organization access, are among its callers (composeTenantApp asks it with a tenant''s own token). It discloses only that organization''s plugin on/off state, for an id the caller already has, and is not an access check. If an access check is added, let a tenant through for their own unit''s organization first, or every tenant is refused.';

-- ── 2. The check functions ──────────────────────────────────────────────
-- Header item 3. Written before the tables, whose CHECKs call them.

-- One number of a JSON object, held to a range: NULL when it is fine, else
-- checkParams' word for what is wrong with it (src/lib/monitoring/params.ts):
-- 'missing', 'not_a_number' (not a JSON number, or not whole where a whole
-- number is required) or 'out_of_range'.
CREATE OR REPLACE FUNCTION public.fn_monitoring_number_problem(
  _object JSONB,
  _field TEXT,
  _min NUMERIC,
  _max NUMERIC,
  _integer BOOLEAN
)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_value JSONB := _object -> _field;
  v_number NUMERIC;
BEGIN
  IF v_value IS NULL THEN
    RETURN 'missing';
  END IF;
  IF jsonb_typeof(v_value) <> 'number' THEN
    RETURN 'not_a_number';
  END IF;
  v_number := (v_value #>> '{}')::NUMERIC;
  IF _integer AND v_number <> trunc(v_number) THEN
    RETURN 'not_a_number';
  END IF;
  IF v_number < _min OR v_number > _max THEN
    RETURN 'out_of_range';
  END IF;
  RETURN NULL;
END;
$$;

-- A rule's params against its detector's parameter schema (header item 3).
-- The fields and ranges are those of the detectors' checkParams:
--   every detector  confirmations  whole, 2 to 10   (CONFIRMATIONS, params.ts)
--                   quietMinutes   whole, 5 to 1440 (QUIET_MINUTES, params.ts)
--   grid-outage     floorV         1 to 400
--                   restoreV       1 to 400, above floorV
-- Fields are judged in checkParams' order (unknown keys, then the common
-- fields, then the detector's own, then the ordering), and the first problem
-- is answered. If a detector's checkParams changes, change this with it;
-- monitoring_records.test.ts fails until both agree.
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
BEGIN
  v_fields := CASE _detector
    WHEN 'gateway-offline' THEN ARRAY['confirmations', 'quietMinutes']
    WHEN 'grid-outage' THEN ARRAY['confirmations', 'quietMinutes', 'floorV', 'restoreV']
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

  RETURN NULL;
END;
$$;

-- An incident's facts against the closed shapes its detector's transitions
-- produce (header item 3): exactly the keys of one transition kind, each a
-- JSON number in its range.
--   gateway-offline  opened    readings
--                    resolved  readings, durationMs
--   grid-outage      opened    voltageV, floorV, readings
--                    resolved  voltageV, restoreV, readings, durationMs
-- readings is whole, 1 to 10 (a confirming run, at most the confirmations);
-- durationMs is whole, 0 to 10^12 (about 31 years); voltageV is 0 to 500
-- (GRID_PLAUSIBLE_MAX_V in grid-outage.ts); floorV and restoreV are a rule's
-- levels, 1 to 400. If a detector's facts change, change this with it;
-- monitoring_records.test.ts fails until both agree.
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
  IF _detector IS NULL OR _detector NOT IN ('gateway-offline', 'grid-outage') THEN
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
    END;
    IF v_problem IS NOT NULL THEN
      RETURN v_field || ':' || v_problem;
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

-- Whether a subject (an edge, a device, or neither for the site) is on a
-- microgrid (header item 12).
CREATE OR REPLACE FUNCTION public.fn_monitoring_subject_on_microgrid(_microgrid UUID, _edge UUID, _device UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN _edge IS NOT NULL THEN EXISTS (
      SELECT 1 FROM public.edges e WHERE e.id = _edge AND e.microgrid_id = _microgrid)
    WHEN _device IS NOT NULL THEN EXISTS (
      SELECT 1 FROM public.devices d JOIN public.edges e ON e.id = d.edge_id
       WHERE d.id = _device AND e.microgrid_id = _microgrid)
    ELSE TRUE
  END;
$$;

-- No GRANT, on purpose (header item 3): the CHECKs, the triggers and the
-- definer functions run them as the owner.
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_number_problem(JSONB, TEXT, NUMERIC, NUMERIC, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_rule_params_error(TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_incident_facts_error(TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_subject_on_microgrid(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

-- ── 3. public.monitoring_rules ──────────────────────────────────────────
-- RFC § 4.4, header items 2, 3, 7 and 8.

CREATE TABLE IF NOT EXISTS public.monitoring_rules (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  microgrid_id  UUID NOT NULL REFERENCES public.microgrids(id) ON DELETE CASCADE,
  detector      TEXT NOT NULL,
  enabled       BOOLEAN NOT NULL,
  params        JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by    UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,

  CONSTRAINT monitoring_rules_microgrid_detector_key UNIQUE (microgrid_id, detector),
  -- Header item 2: the detectors with a SQL shape. Not the battery ones yet.
  CONSTRAINT monitoring_rules_detector_known CHECK (detector = ANY (ARRAY['gateway-offline', 'grid-outage']::TEXT[])),
  CONSTRAINT monitoring_rules_params_valid CHECK (public.fn_monitoring_rule_params_error(detector, params) IS NULL),
  CONSTRAINT monitoring_rules_updated_after_created CHECK (updated_at >= created_at)
);

-- ── 4. public.monitoring_detector_state ─────────────────────────────────
-- RFC § 4.3, header items 9 and 12.

CREATE TABLE IF NOT EXISTS public.monitoring_detector_state (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  microgrid_id       UUID NOT NULL REFERENCES public.microgrids(id) ON DELETE CASCADE,
  detector           TEXT NOT NULL,
  subject_edge_id    UUID NULL REFERENCES public.edges(id) ON DELETE CASCADE,
  subject_device_id  UUID NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  -- The open incident as the detector keeps it (DetectorState.open).
  open_depth         SMALLINT NULL,
  open_severity      TEXT NULL,
  open_opened_at     TIMESTAMPTZ NULL,
  open_since         TIMESTAMPTZ NULL,
  -- Readings in a row toward the next change (DetectorState.run).
  run_toward         TEXT NULL,
  run_count          SMALLINT NULL,
  run_depth          SMALLINT NULL,
  run_since          TIMESTAMPTZ NULL,
  -- DetectorState.lastAt, lastUsableAt and resolvedAt.
  last_reading_at    TIMESTAMPTZ NULL,
  last_usable_at     TIMESTAMPTZ NULL,
  resolved_at        TIMESTAMPTZ NULL,
  -- When an evaluation last wrote this row, and when one was last attempted.
  last_evaluated_at  TIMESTAMPTZ NOT NULL,
  last_attempt_at    TIMESTAMPTZ NOT NULL,

  CONSTRAINT monitoring_detector_state_detector_known CHECK (detector = ANY (ARRAY['gateway-offline', 'grid-outage']::TEXT[])),
  CONSTRAINT monitoring_detector_state_one_subject CHECK (num_nonnulls(subject_edge_id, subject_device_id) <= 1),
  CONSTRAINT monitoring_detector_state_open_whole CHECK (
    num_nulls(open_depth, open_severity, open_opened_at, open_since) IN (0, 4)),
  CONSTRAINT monitoring_detector_state_open_shape CHECK (
    open_depth IS NULL OR (open_depth >= 1 AND open_depth <= 32 AND open_severity IN ('warn', 'critical') AND open_since <= open_opened_at)),
  CONSTRAINT monitoring_detector_state_run_whole CHECK (
    num_nulls(run_toward, run_count, run_depth, run_since) IN (0, 4)),
  CONSTRAINT monitoring_detector_state_run_shape CHECK (
    run_toward IS NULL OR (run_toward IN ('open', 'escalate', 'resolve') AND run_count >= 1 AND run_count <= 10 AND run_depth >= 0 AND run_depth <= 32))
);

CREATE UNIQUE INDEX IF NOT EXISTS monitoring_detector_state_subject_key
  ON public.monitoring_detector_state (microgrid_id, detector, subject_edge_id, subject_device_id) NULLS NOT DISTINCT;
-- MON 5's run takes the microgrids attempted longest ago first.
CREATE INDEX IF NOT EXISTS monitoring_detector_state_attempt_idx
  ON public.monitoring_detector_state (last_attempt_at);
-- The cascades from edges and devices find a subject's rows.
CREATE INDEX IF NOT EXISTS monitoring_detector_state_edge_idx
  ON public.monitoring_detector_state (subject_edge_id) WHERE subject_edge_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS monitoring_detector_state_device_idx
  ON public.monitoring_detector_state (subject_device_id) WHERE subject_device_id IS NOT NULL;

-- ── 5. public.monitoring_incidents ──────────────────────────────────────
-- RFC § 4.3, header items 2, 3, 10, 11 and 12.

CREATE TABLE IF NOT EXISTS public.monitoring_incidents (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  microgrid_id       UUID NOT NULL REFERENCES public.microgrids(id) ON DELETE CASCADE,
  detector           TEXT NOT NULL,
  subject_edge_id    UUID NULL REFERENCES public.edges(id) ON DELETE CASCADE,
  subject_device_id  UUID NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  severity           TEXT NOT NULL,
  started_at         TIMESTAMPTZ NOT NULL,
  opened_at          TIMESTAMPTZ NOT NULL,
  escalated_at       TIMESTAMPTZ NULL,
  resolved_at        TIMESTAMPTZ NULL,
  resolution         TEXT NULL,
  facts              JSONB NOT NULL,

  CONSTRAINT monitoring_incidents_detector_known CHECK (detector = ANY (ARRAY['gateway-offline', 'grid-outage']::TEXT[])),
  CONSTRAINT monitoring_incidents_one_subject CHECK (num_nonnulls(subject_edge_id, subject_device_id) <= 1),
  CONSTRAINT monitoring_incidents_severity_known CHECK (severity IN ('warn', 'critical')),
  CONSTRAINT monitoring_incidents_resolution_known CHECK (resolution IS NULL OR resolution IN ('recovered', 'unchecked')),
  CONSTRAINT monitoring_incidents_resolved_with_resolution CHECK ((resolved_at IS NULL) = (resolution IS NULL)),
  CONSTRAINT monitoring_incidents_started_before_opened CHECK (started_at <= opened_at),
  CONSTRAINT monitoring_incidents_escalated_after_opened CHECK (escalated_at IS NULL OR escalated_at >= opened_at),
  CONSTRAINT monitoring_incidents_resolved_after_changes CHECK (
    resolved_at IS NULL OR (resolved_at >= opened_at AND (escalated_at IS NULL OR resolved_at >= escalated_at))),
  CONSTRAINT monitoring_incidents_facts_valid CHECK (public.fn_monitoring_incident_facts_error(detector, facts) IS NULL)
);

-- Header item 11: one open incident per condition, site-level ones included.
CREATE UNIQUE INDEX IF NOT EXISTS monitoring_incidents_open_key
  ON public.monitoring_incidents (microgrid_id, detector, subject_edge_id, subject_device_id) NULLS NOT DISTINCT
  WHERE resolved_at IS NULL;
-- The incidents views (MON 6) read a microgrid's, newest first.
CREATE INDEX IF NOT EXISTS monitoring_incidents_microgrid_idx
  ON public.monitoring_incidents (microgrid_id, opened_at DESC);
-- MON 5's retention pass reads resolved incidents oldest first.
CREATE INDEX IF NOT EXISTS monitoring_incidents_resolved_idx
  ON public.monitoring_incidents (resolved_at) WHERE resolved_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS monitoring_incidents_org_idx
  ON public.monitoring_incidents (org_id);
-- The cascades from edges and devices find a subject's rows.
CREATE INDEX IF NOT EXISTS monitoring_incidents_edge_idx
  ON public.monitoring_incidents (subject_edge_id) WHERE subject_edge_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS monitoring_incidents_device_idx
  ON public.monitoring_incidents (subject_device_id) WHERE subject_device_id IS NOT NULL;

-- ── Privileges, row security, policies ──────────────────────────────────

ALTER TABLE public.monitoring_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoring_detector_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoring_incidents ENABLE ROW LEVEL SECURITY;

-- Header item 5.
REVOKE ALL ON public.monitoring_rules, public.monitoring_detector_state, public.monitoring_incidents
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.monitoring_rules, public.monitoring_incidents TO authenticated;

-- Header item 4.
DROP POLICY IF EXISTS "Staff can read monitoring rules of microgrids they can access" ON public.monitoring_rules;
CREATE POLICY "Staff can read monitoring rules of microgrids they can access"
  ON public.monitoring_rules FOR SELECT TO authenticated
  USING (user_can_access_microgrid(microgrid_id));

DROP POLICY IF EXISTS "Staff can read the incidents of microgrids they can access" ON public.monitoring_incidents;
CREATE POLICY "Staff can read the incidents of microgrids they can access"
  ON public.monitoring_incidents FOR SELECT TO authenticated
  USING (user_can_access_microgrid(microgrid_id));

-- ── Guard triggers ──────────────────────────────────────────────────────
-- Header items 12 and 13. Each refuses with SQLSTATE 55000, a message
-- starting with its code, and DETAIL the code. The columns are enumerated
-- literally; a new column on one of these tables goes into its guard in a
-- new migration, and into the column pin in monitoring_records.test.ts,
-- which fails until both do.

CREATE OR REPLACE FUNCTION public.fn_monitoring_rules_guard_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.microgrid_id IS DISTINCT FROM OLD.microgrid_id
     OR NEW.detector IS DISTINCT FROM OLD.detector
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'monitoring_rule_immutable: a rule''s microgrid, detector and creation are fixed'
      USING ERRCODE = '55000', DETAIL = 'monitoring_rule_immutable';
  END IF;
  -- enabled, params, updated_at and updated_by may change: each change
  -- records who and when (header item 8), and the cascade from auth.users
  -- sets updated_by to NULL.
  IF NEW.updated_at < OLD.updated_at THEN
    RAISE EXCEPTION 'monitoring_rule_time: a rule''s change time never goes back'
      USING ERRCODE = '55000', DETAIL = 'monitoring_rule_time';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_monitoring_detector_state_guard_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.microgrid_id IS DISTINCT FROM OLD.microgrid_id
     OR NEW.detector IS DISTINCT FROM OLD.detector
     OR NEW.subject_edge_id IS DISTINCT FROM OLD.subject_edge_id
     OR NEW.subject_device_id IS DISTINCT FROM OLD.subject_device_id THEN
    RAISE EXCEPTION 'monitoring_state_immutable: a state row''s microgrid, detector and subject are fixed'
      USING ERRCODE = '55000', DETAIL = 'monitoring_state_immutable';
  END IF;
  IF NEW.last_evaluated_at < OLD.last_evaluated_at
     OR NEW.last_attempt_at < OLD.last_attempt_at THEN
    RAISE EXCEPTION 'monitoring_state_time: a state row''s evaluation and attempt times never go back'
      USING ERRCODE = '55000', DETAIL = 'monitoring_state_time';
  END IF;
  -- The detector's state, which each evaluation replaces:
  -- open_depth, open_severity, open_opened_at and open_since may change.
  -- run_toward, run_count, run_depth and run_since may change.
  -- last_reading_at, last_usable_at and resolved_at may change.
  -- last_evaluated_at and last_attempt_at may change, never back (above).
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_monitoring_incidents_guard_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_escalating BOOLEAN;
  v_resolving BOOLEAN;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.microgrid_id IS DISTINCT FROM OLD.microgrid_id
     OR NEW.detector IS DISTINCT FROM OLD.detector
     OR NEW.subject_edge_id IS DISTINCT FROM OLD.subject_edge_id
     OR NEW.subject_device_id IS DISTINCT FROM OLD.subject_device_id
     OR NEW.started_at IS DISTINCT FROM OLD.started_at
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'monitoring_incident_immutable: an incident''s identity, subject, start and opening are fixed'
      USING ERRCODE = '55000', DETAIL = 'monitoring_incident_immutable';
  END IF;

  -- A resolved incident never changes.
  IF OLD.resolved_at IS NOT NULL
     AND (NEW.severity IS DISTINCT FROM OLD.severity
          OR NEW.escalated_at IS DISTINCT FROM OLD.escalated_at
          OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at
          OR NEW.resolution IS DISTINCT FROM OLD.resolution
          OR NEW.facts IS DISTINCT FROM OLD.facts) THEN
    RAISE EXCEPTION 'monitoring_incident_resolved: a resolved incident does not change'
      USING ERRCODE = '55000', DETAIL = 'monitoring_incident_resolved';
  END IF;

  -- Escalation: escalated_at moves forward, never back and never to NULL.
  v_escalating := NEW.escalated_at IS DISTINCT FROM OLD.escalated_at;
  IF v_escalating AND (NEW.escalated_at IS NULL OR (OLD.escalated_at IS NOT NULL AND NEW.escalated_at <= OLD.escalated_at)) THEN
    RAISE EXCEPTION 'monitoring_incident_escalation: an escalation moves forward'
      USING ERRCODE = '55000', DETAIL = 'monitoring_incident_escalation';
  END IF;
  -- severity rises only with an escalation, from warn to critical.
  IF NEW.severity IS DISTINCT FROM OLD.severity
     AND NOT (v_escalating AND OLD.severity = 'warn' AND NEW.severity = 'critical') THEN
    RAISE EXCEPTION 'monitoring_incident_escalation: severity rises only with an escalation, and never falls'
      USING ERRCODE = '55000', DETAIL = 'monitoring_incident_escalation';
  END IF;

  -- Resolution: resolved_at and resolution are set once, together (the
  -- CHECKs keep them together).
  v_resolving := OLD.resolved_at IS NULL AND NEW.resolved_at IS NOT NULL;
  IF v_resolving AND v_escalating THEN
    RAISE EXCEPTION 'monitoring_incident_escalation: an incident is escalated or resolved, not both at once'
      USING ERRCODE = '55000', DETAIL = 'monitoring_incident_escalation';
  END IF;

  -- facts change only with an escalation or the resolution.
  IF NEW.facts IS DISTINCT FROM OLD.facts AND NOT (v_escalating OR v_resolving) THEN
    RAISE EXCEPTION 'monitoring_incident_facts: an incident''s facts change only when it is escalated or resolved'
      USING ERRCODE = '55000', DETAIL = 'monitoring_incident_facts';
  END IF;

  RETURN NEW;
END;
$$;

-- Header item 12: the subject is on the row's microgrid.
CREATE OR REPLACE FUNCTION public.fn_monitoring_detector_state_guard_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.fn_monitoring_subject_on_microgrid(NEW.microgrid_id, NEW.subject_edge_id, NEW.subject_device_id) THEN
    RAISE EXCEPTION 'monitoring_subject_elsewhere: the subject is not on this microgrid'
      USING ERRCODE = '55000', DETAIL = 'monitoring_subject_elsewhere';
  END IF;
  RETURN NEW;
END;
$$;

-- Header item 12: the subject is on the row's microgrid, and org_id is the
-- microgrid's organization through its community.
CREATE OR REPLACE FUNCTION public.fn_monitoring_incidents_guard_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.fn_monitoring_subject_on_microgrid(NEW.microgrid_id, NEW.subject_edge_id, NEW.subject_device_id) THEN
    RAISE EXCEPTION 'monitoring_subject_elsewhere: the subject is not on this microgrid'
      USING ERRCODE = '55000', DETAIL = 'monitoring_subject_elsewhere';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.microgrids m JOIN public.communities c ON c.id = m.community_id
     WHERE m.id = NEW.microgrid_id AND c.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'monitoring_org_mismatch: the organization is not the microgrid''s'
      USING ERRCODE = '55000', DETAIL = 'monitoring_org_mismatch';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_monitoring_rules_guard_update() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_detector_state_guard_update() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_incidents_guard_update() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_detector_state_guard_insert() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_incidents_guard_insert() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_monitoring_rules_guard_update ON public.monitoring_rules;
CREATE TRIGGER trg_monitoring_rules_guard_update
  BEFORE UPDATE ON public.monitoring_rules
  FOR EACH ROW EXECUTE FUNCTION public.fn_monitoring_rules_guard_update();

DROP TRIGGER IF EXISTS trg_monitoring_detector_state_guard_update ON public.monitoring_detector_state;
CREATE TRIGGER trg_monitoring_detector_state_guard_update
  BEFORE UPDATE ON public.monitoring_detector_state
  FOR EACH ROW EXECUTE FUNCTION public.fn_monitoring_detector_state_guard_update();

DROP TRIGGER IF EXISTS trg_monitoring_incidents_guard_update ON public.monitoring_incidents;
CREATE TRIGGER trg_monitoring_incidents_guard_update
  BEFORE UPDATE ON public.monitoring_incidents
  FOR EACH ROW EXECUTE FUNCTION public.fn_monitoring_incidents_guard_update();

DROP TRIGGER IF EXISTS trg_monitoring_detector_state_guard_insert ON public.monitoring_detector_state;
CREATE TRIGGER trg_monitoring_detector_state_guard_insert
  BEFORE INSERT ON public.monitoring_detector_state
  FOR EACH ROW EXECUTE FUNCTION public.fn_monitoring_detector_state_guard_insert();

DROP TRIGGER IF EXISTS trg_monitoring_incidents_guard_insert ON public.monitoring_incidents;
CREATE TRIGGER trg_monitoring_incidents_guard_insert
  BEFORE INSERT ON public.monitoring_incidents
  FOR EACH ROW EXECUTE FUNCTION public.fn_monitoring_incidents_guard_insert();

-- ── fn_monitoring_set_rule ──────────────────────────────────────────────
-- RFC § 4.4, header items 6 to 8. The caller sets one detector's rule for a
-- microgrid they can access: whether it runs, and its params. A repeated
-- call with the same values leaves the same rule (only updated_at and
-- updated_by move), so it is safe to repeat. Returns the row. Refusals in
-- order:
--   monitoring_unauthenticated (42501), monitoring_arguments (22023),
--   monitoring_forbidden (42501), monitoring_disabled (55000),
--   monitoring_detector_unknown (22023), monitoring_params_invalid (22023,
--   HINT '<field>:<problem>').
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

  RETURN v_row;
END;
$$;

-- Header item 6: decided by auth.uid(), which the service role does not
-- carry, so authenticated alone (the operations functions' exception to the
-- definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_set_rule(UUID, TEXT, BOOLEAN, JSONB) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_monitoring_set_rule(UUID, TEXT, BOOLEAN, JSONB) TO authenticated;

-- ── fn_monitoring_health ────────────────────────────────────────────────
-- RFC § 4.3, § 6: what the monitoring.checking watcher (MON 6) reads, times
-- only, one row per microgrid of the organization:
--   last_evaluated_at  the latest evaluation of any of its state rows;
--   last_attempt_at    the latest attempt at it.
-- Both are NULL for a microgrid never checked. The watcher reads through the
-- person's own client, which cannot read the state table (header item 4).
-- Refusals: monitoring_unauthenticated, monitoring_arguments,
-- monitoring_forbidden. It asks no plugin (header item 6).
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

  RETURN QUERY
  SELECT m.id,
         max(s.last_evaluated_at),
         max(s.last_attempt_at)
    FROM public.microgrids m
    JOIN public.communities c ON c.id = m.community_id
    LEFT JOIN public.monitoring_detector_state s ON s.microgrid_id = m.id
   WHERE c.org_id = _org_id
   GROUP BY m.id
   ORDER BY m.id;
END;
$$;

-- Header item 6: decided by auth.uid(), which the service role does not
-- carry, so authenticated alone (the operations functions' exception to the
-- definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_health(UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_monitoring_health(UUID) TO authenticated;
