-- Monitoring's scheduled check, the monitoring-evaluate job (#472, MON 5;
-- RFC #454 § 4.3, § 4.6, § 4.9, § 5.1, § 5.3, § 5.4, § 6, decisions 2 to 5
-- and 11; RFC #398 § 5; ADR-010 decisions 2, 3, 5 and 7; ADR-011).
--
--  1. What this adds:
--       - the job: fn_worker_job_spec re-issued with 'monitoring-evaluate'
--         (an installation application job, a duty, of the monitoring
--         plugin) beside 20261209130000's 'notifying-deliver', its
--         worker row and that worker's 'created' event, and its pg_cron
--         entry, mgm-monitoring-evaluate, every two minutes, which
--         calls fn_monitoring_evaluate_tick (section 2);
--       - the topic: 'monitoring.incident' added to the topic CHECKs on
--         notifying_subscriptions and notifying_notices (section 3), in the
--         same commit as the topic's registration in noticeTopics
--         (src/lib/monitoring/incident-topic.ts);
--       - one table, monitoring_microgrid_attempts (section 3a): when a
--         run last attempted each microgrid, which exists before the first
--         evaluation writes a state row, so a microgrid that is skipped or
--         fails before then still moves to the back of the order;
--       - four worker functions, each checking a live lease of the job's
--         worker first (section 4): fn_monitoring_due (what a run takes),
--         fn_monitoring_apply (one microgrid's evaluation, its incidents and
--         the hand-over of their notices to Notifying),
--         fn_monitoring_mark_attempt (a microgrid that was not evaluated
--         moves to the back of the order) and fn_monitoring_retain (resolved
--         incidents deleted after 400 days).
--     Nothing else: no other table, column, policy or grant on a table
--     changes.
--     The views, watchers, action and pages are MON 6 (#473); the battery
--     detectors' rules MON 7 (#474); notifying-deliver, which sends what
--     this hands over, is NTF 2's (#469, 20261209130000, which this
--     migration follows).
--
--  2. The job (RFC #398 § 4.1, § 4.6, § 5; RFC #454 § 5.1). WORKER_JOBS
--     (src/lib/runtime/worker-jobs.ts) gains its entry in this commit, and
--     worker-jobs.test.ts fails while it and fn_worker_job_spec differ. A
--     duty: this migration creates its one worker and the 'created' event,
--     with no actor, and code-owner review of this file is its approval;
--     a super admin may pause it for at most 24 hours (the workers view,
--     20261209100000) and nobody ends it. While Monitoring is off for an
--     organization the job takes no work from it ('skip', per
--     organization); its retention step ignores that (section 4d).
--     The cron entry posts to the job's route with net.http_post, reading
--     the route's URL (Vault 'mgm_monitoring_evaluate_url') and the
--     scheduler's header secret (Vault 'mgm_scheduler_secret') from Vault,
--     as mgm-payments-reconcile reads its own, and sends the secret in the
--     x-mgm-scheduler-secret header, never in Authorization: Bearer, which
--     middleware reads as a client's token (src/lib/runtime/scheduler.ts).
--     With either Vault entry missing the tick raises, so the cron run is
--     recorded as failed in cron.job_run_details and nothing is called, as
--     fn_payment_run_worker does. pg_net's own timeout, 70 seconds, is
--     longer than the route's run (its time bound, 45 seconds, and its
--     maxDuration, 60 seconds); the route records its run whatever pg_net
--     waits for. fn_monitoring_evaluate_tick is executable by no API role:
--     pg_cron runs it as postgres. docs/runbooks/backup-and-restore.md
--     re-creates the cron entry after a restore, as it does the payments
--     one, and has the URL's Vault row.
--
--  3. The topic CHECKs (20261208150000 header item 2): each lists the
--     topics the runtime root registers in noticeTopics, written
--     ARRAY[...]::TEXT[], and src/lib/notifying/__tests__/registries.test.ts
--     builds the root and fails while the registered topics and the newest
--     migration's two lists differ. No row exists under the old lists (they
--     listed no topic), so nothing is rewritten.
--
--  4. The worker functions (RFC #454 § 4.3, § 5.1, § 5.3, § 5.4). Each
--     takes the worker and the run the route leased, and calls
--     fn_worker_lease_live(_worker, 'monitoring-evaluate', _run) before it
--     reads or locks anything of its own (20261208170000 header item 5), so
--     every read and write belongs to a live run of this job's worker.
--     a. fn_monitoring_due(_worker, _run, _limit): the microgrids a run
--        takes, at most _limit (1 to 200): every microgrid with at least
--        one gateway (an edges row), of an organization where
--        mgm_plugin_enabled_for_org(org, 'monitoring') and
--        mgm_plugin_enabled_for_org(org, 'metering') are both true, those
--        attempted longest ago first (the newest of the microgrid's
--        monitoring_microgrid_attempts row and its state rows'
--        last_attempt_at; never attempted first). A gateway is what the job
--        checks, so a microgrid with none is not taken, and an organization
--        with Metering off is not taken either: the job could only read
--        nothing from it, so it must not hold a slot of the run's cap
--        (MICROGRIDS_PER_RUN). Whether a microgrid's metering backend is
--        configured is Metering's to answer, which the route's read does (a
--        source with no configuration is counted as skipped, not as an
--        outage), and the attempt is stamped on the attempts row whether or
--        not a state row exists, so fifty or more such microgrids cannot
--        keep the healthy ones out of every run. Each row carries what the route needs
--        and nothing a person did not enter: the organization, the
--        microgrid's name and time zone (the topic's labels, RFC § 4.6),
--        when Monitoring was last turned on for the organization (section
--        4e), the stored state rows with their last_evaluated_at as text
--        and the open incident of each, and the stored rules.
--     b. fn_monitoring_apply(_worker, _run, _microgrid, _turned_on_at,
--        _labels, _evaluations): one microgrid's evaluation, in one
--        transaction. It refuses malformed arguments (22023, DETAIL
--        monitoring_apply_arguments) and a call outside a live lease
--        (55000, worker_lease_not_live). It answers, writing nothing:
--          'plugin_off'  Monitoring is off for the microgrid's organization
--                        (asked again, RFC § 4.9);
--          'stale'       the microgrid is gone, or anything the route read
--                        has changed since: a state row's last_evaluated_at
--                        (each state row the evaluation names is locked FOR
--                        UPDATE first, and a row that now exists where the
--                        route read none, or the reverse, counts), the time
--                        Monitoring was last turned on, the labels, or an
--                        open incident a transition names (RFC § 4.3);
--        otherwise 'applied', with its counts, after it has, in order:
--          - resolved as 'unchecked', with no notice, every incident of the
--            microgrid left open from before Monitoring was last turned on
--            (section 4e);
--          - written each state row (inserted, or updated in place), with
--            last_evaluated_at and last_attempt_at set to now() and never
--            moved back;
--          - opened, escalated or resolved ('recovered') the incident of
--            each transition, the opened one under the id the route chose,
--            so the notice it parsed can name it;
--          - while mgm_plugin_enabled_for_org(org, 'notifying') is true,
--            handed each transition's notice to Notifying by calling
--            fn_notifying_enqueue itself, as its owner (RFC § 5.3), with
--            topic 'monitoring.incident', the transition's kind as event,
--            its severity, the incident as source and '<incident>:<event>'
--            as dedupe key, the facts the route parsed against the topic's
--            shape, and the labels it read itself in this transaction.
--        The microgrid is serialized by a transaction-level advisory lock
--        taken after the lease check and before the state rows, so two
--        evaluations of one microgrid with no state row yet cannot both
--        insert. Any refusal from a write (a CHECK, a guard, the open
--        incident's index, fn_notifying_enqueue's refusals) raises and rolls
--        the whole microgrid back with it, notices included, so a transition
--        and its notice commit together or not at all (RFC § 5.3).
--     c. fn_monitoring_mark_attempt(_worker, _run, _microgrid): stamps
--        last_attempt_at = now() (never back) on the microgrid's
--        monitoring_microgrid_attempts row (inserted if there is none) and
--        on its state rows, so a microgrid that failed or was skipped moves
--        to the back of the order whether or not it was ever evaluated
--        (RFC § 5.3). Answers the state rows stamped, which is 0 for a
--        microgrid never evaluated; it is still stamped. fn_monitoring_apply
--        stamps the attempts row too when it applies, so a microgrid whose
--        evaluation wrote no state row (every detector off) moves back
--        as well. A microgrid that no longer exists is not recorded.
--     d. fn_monitoring_retain(_worker, _run, _limit): deletes at most
--        _limit (1 to 1000) incidents resolved more than 400 days ago
--        (decision 11), oldest first, FOR UPDATE SKIP LOCKED, across all
--        organizations whatever their Monitoring state: it only removes, so
--        the job's 'skip' does not apply to it (RFC § 4.3, RFC #398 § 4.5),
--        and the route calls it once per run, before it takes any
--        microgrid, so it runs in a run that evaluates nothing. Answers the
--        rows deleted and, when any eligible row remains, how many seconds
--        ago the oldest of them became eligible, which the route records
--        under oldest_eligible_seconds and the workers view flags over a
--        day (20261209100000 header item 9). The issue listed the
--        retention under fn_monitoring_apply; it is a function of its own
--        because apply runs per microgrid and a run may apply none.
--     e. "Last turned on" is the created_at of the newest
--        mgm_plugin_audit_log row for the organization and 'monitoring'
--        with new_enabled true and previous_enabled not true (RFC § 4.9;
--        never mgm_plugins.updated_at, which moves on every re-save). A
--        state row last evaluated before it is treated as absent by the
--        route, and an incident opened before it is resolved as 'unchecked'
--        by apply, with no notice: nothing is carried across a time the
--        plugin was off. NULL when the plugin was never turned on through
--        fn_mgm_set_plugin_enabled.
--
--  5. Grants (RFC #398 open question 1, option (a), decided for this job;
--     RFC #454 § 5.4). The four worker functions REVOKE EXECUTE FROM PUBLIC,
--     anon, authenticated and GRANT service_role alone: their only caller is
--     the job's route, which holds the service role anyway (reading a site
--     decrypts the microgrid's stored credential), and no person or client
--     token may call them. This is the exception to CLAUDE.md's SECURITY
--     DEFINER grant convention that the lease functions make too. Revoking
--     from PUBLIC keeps mgm_agent and mgm_worker out. The lease check
--     records, it does not narrow: anyone holding the service-role key can
--     open a lease and then call them, so the key itself stays the
--     boundary, as it is for the payments worker. fn_notifying_enqueue stays
--     executable by no role (20261208150000 header item 6): apply, owned by
--     postgres, calls it as its owner. fn_monitoring_evaluate_tick and the
--     helper fn_monitoring_turned_on_at are executable by no API role.
--     monitoring_evaluate.test.ts pins the grants.
--
--  6. Lock order. fn_worker_lease_live takes the worker row FOR SHARE, so
--     it comes first (a settle or a new lease waits for the transaction);
--     then apply's advisory lock on the microgrid, then its state rows,
--     then its incidents; fn_notifying_enqueue reads the worker row
--     without a lock and takes KEY SHARE on subscriptions. The retention
--     pass takes no advisory lock and skips locked rows.
--
--  7. Realtime: monitoring_microgrid_attempts does not join supabase_realtime
--     (agent_role.test.ts fails otherwise), and no other table changes.
--
--  8. Running release: the release before this one has no route at
--     /api/workers/monitoring-evaluate, so until the application ships, a
--     tick that finds its Vault entries reaches a 404 (no lease is opened,
--     nothing is written); a tick without them raises. Apply the migration
--     with the release that ships the route, and set the URL's Vault entry
--     then (docs/releasing.md). No organization has Monitoring on before
--     this release has the route (it is off by default), so no cutover.
--
--  9. Rollback:
--       SELECT cron.unschedule('mgm-monitoring-evaluate');
--       DROP FUNCTION IF EXISTS public.fn_monitoring_evaluate_tick();
--       DROP FUNCTION IF EXISTS public.fn_monitoring_retain(UUID, UUID, INTEGER);
--       DROP FUNCTION IF EXISTS public.fn_monitoring_mark_attempt(UUID, UUID, UUID);
--       DROP FUNCTION IF EXISTS public.fn_monitoring_apply(UUID, UUID, UUID, TIMESTAMPTZ, JSONB, JSONB);
--       DROP FUNCTION IF EXISTS public.fn_monitoring_due(UUID, UUID, INTEGER);
--       DROP FUNCTION IF EXISTS public.fn_monitoring_turned_on_at(UUID);
--       DROP TABLE IF EXISTS public.monitoring_microgrid_attempts;
--       DELETE FROM public.mgm_workers WHERE job = 'monitoring-evaluate';
--     then re-issue fn_worker_job_spec as 20261209130000 wrote it (with
--     'notifying-deliver' only) and the two topic CHECKs as 20261208150000
--     wrote them, after deleting every
--     notice, delivery and subscription of 'monitoring.incident'; and remove
--     the WORKER_JOBS and WORKER_ROUTES entries and the topic's registration.
--
-- Idempotent: CREATE OR REPLACE, DROP ... IF EXISTS, an insert that does
-- nothing for an existing worker, and cron.schedule, which replaces a job of
-- the same name, so a re-run converges on the same state.

-- ── 1. The job ──────────────────────────────────────────────────────────
-- In the shape 20261208120000 gives at the function (worker-jobs.test.ts
-- parses it), re-issued whole with every job: 20261209130000's
-- 'notifying-deliver' and this migration's 'monitoring-evaluate'. A later
-- job's migration re-issues it again with all of them.
CREATE OR REPLACE FUNCTION public.fn_worker_job_spec(
  _job TEXT,
  OUT plugin TEXT,
  OUT scope TEXT,
  OUT kind TEXT,
  OUT failure_limit INTEGER,
  OUT while_off TEXT
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  CASE _job
    WHEN 'notifying-deliver' THEN
      plugin := 'notifying'; scope := 'installation'; kind := 'application';
      failure_limit := 5; while_off := 'skip';
    WHEN 'monitoring-evaluate' THEN
      plugin := 'monitoring'; scope := 'installation'; kind := 'application';
      failure_limit := 5; while_off := 'skip';
    ELSE NULL;
  END CASE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_worker_job_spec(TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- The duty's worker and its 'created' event, written once (header item 2).
WITH created AS (
  INSERT INTO public.mgm_workers (job, scope_type, org_id, label)
  VALUES ('monitoring-evaluate', 'installation', NULL, 'Monitoring: check every site every two minutes')
  ON CONFLICT ON CONSTRAINT mgm_workers_job_org_key DO NOTHING
  RETURNING id
)
INSERT INTO public.mgm_worker_events (worker_id, action, actor_user_id)
SELECT id, 'created', NULL FROM created;

-- ── 2. The cron entry ───────────────────────────────────────────────────
-- Header item 2.
CREATE OR REPLACE FUNCTION public.fn_monitoring_evaluate_tick()
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_url TEXT;
  v_secret TEXT;
BEGIN
  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'mgm_monitoring_evaluate_url' LIMIT 1;
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'mgm_scheduler_secret' LIMIT 1;
  IF v_url IS NULL OR v_secret IS NULL THEN
    RAISE EXCEPTION 'monitoring-evaluate: Vault entries mgm_monitoring_evaluate_url and mgm_scheduler_secret are required';
  END IF;
  RETURN net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-mgm-scheduler-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 70000
  );
END;
$$;

-- No GRANT, on purpose: pg_cron runs it as postgres (header item 5).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_evaluate_tick() FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule('mgm-monitoring-evaluate', '*/2 * * * *', 'SELECT public.fn_monitoring_evaluate_tick()');

-- ── 3. The topic CHECKs ─────────────────────────────────────────────────
-- Header item 3: the topics noticeTopics registers.
ALTER TABLE public.notifying_subscriptions
  DROP CONSTRAINT IF EXISTS notifying_subscriptions_topic_known;
ALTER TABLE public.notifying_subscriptions
  ADD CONSTRAINT notifying_subscriptions_topic_known CHECK (topic = ANY (ARRAY['monitoring.incident']::TEXT[]));

ALTER TABLE public.notifying_notices
  DROP CONSTRAINT IF EXISTS notifying_notices_topic_known;
ALTER TABLE public.notifying_notices
  ADD CONSTRAINT notifying_notices_topic_known CHECK (topic = ANY (ARRAY['monitoring.incident']::TEXT[]));

-- ── 3a. public.monitoring_microgrid_attempts ────────────────────────────
-- Header item 1 and 4a. One row per microgrid a run has attempted: the
-- order fn_monitoring_due takes microgrids in must not depend on a state
-- row, which a microgrid gets only once an evaluation is applied. It goes
-- with its microgrid (the cascade), so nothing prunes it, and it is
-- bounded by the number of microgrids. Written by fn_monitoring_apply and
-- fn_monitoring_mark_attempt only; no API role reads or writes it
-- (service_role included: the worker functions are SECURITY DEFINER and its
-- owner writes), and mgm_agent holds nothing on it. If a view ever needs
-- when a microgrid was last checked, it reads the state rows' last_evaluated_at
-- or a function of its own, not this table's grants.
CREATE TABLE IF NOT EXISTS public.monitoring_microgrid_attempts (
  microgrid_id     UUID PRIMARY KEY REFERENCES public.microgrids(id) ON DELETE CASCADE,
  last_attempt_at  TIMESTAMPTZ NOT NULL
);

ALTER TABLE public.monitoring_microgrid_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoring_microgrid_attempts FROM PUBLIC, anon, authenticated, service_role;

-- ── 4. The worker functions ─────────────────────────────────────────────

-- Header item 4e: when Monitoring was last turned on for an organization.
CREATE OR REPLACE FUNCTION public.fn_monitoring_turned_on_at(_org_id UUID)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT max(a.created_at)
    FROM public.mgm_plugin_audit_log a
   WHERE a.org_id = _org_id
     AND a.plugin_name = 'monitoring'
     AND a.new_enabled
     AND a.previous_enabled IS NOT TRUE;
$$;

-- No GRANT, on purpose: its callers are the definer functions below.
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_turned_on_at(UUID) FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_monitoring_due ───────────────────────────────────────────────────
-- Header item 4a. states and rules are JSON arrays; each state's times are
-- ISO 8601 text to the microsecond, as jsonb prints a timestamptz, so the
-- route hands last_evaluated_at back to apply unchanged and the comparison
-- is exact.
CREATE OR REPLACE FUNCTION public.fn_monitoring_due(_worker UUID, _run UUID, _limit INTEGER)
RETURNS TABLE (
  microgrid_id UUID,
  org_id UUID,
  microgrid_name TEXT,
  timezone TEXT,
  turned_on_at TIMESTAMPTZ,
  states JSONB,
  rules JSONB
)
LANGUAGE plpgsql
-- Not STABLE: the lease check takes the worker row FOR SHARE, which
-- PostgREST's read-only transaction for a STABLE function refuses.
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _limit IS NULL OR _limit NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'monitoring_due_arguments: a worker, a run and a limit of 1 to 200'
      USING ERRCODE = '22023', DETAIL = 'monitoring_due_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'monitoring-evaluate', _run);

  RETURN QUERY
  WITH candidates AS (
    SELECT m.id, c.org_id AS org, m.name, m.timezone
      FROM public.microgrids m
      JOIN public.communities c ON c.id = m.community_id
     WHERE EXISTS (SELECT 1 FROM public.edges e WHERE e.microgrid_id = m.id)
       AND public.mgm_plugin_enabled_for_org(c.org_id, 'monitoring')
       AND public.mgm_plugin_enabled_for_org(c.org_id, 'metering')
  ),
  ordered AS (
    SELECT k.*,
           GREATEST(
             (SELECT a.last_attempt_at FROM public.monitoring_microgrid_attempts a WHERE a.microgrid_id = k.id),
             (SELECT max(s.last_attempt_at) FROM public.monitoring_detector_state s WHERE s.microgrid_id = k.id)) AS attempted
      FROM candidates k
     ORDER BY attempted NULLS FIRST, k.id
     LIMIT _limit
  )
  SELECT o.id,
         o.org,
         o.name,
         o.timezone,
         public.fn_monitoring_turned_on_at(o.org),
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'detector', s.detector,
                    'subject_edge_id', s.subject_edge_id,
                    'subject_device_id', s.subject_device_id,
                    'open_depth', s.open_depth,
                    'open_severity', s.open_severity,
                    'open_opened_at', s.open_opened_at,
                    'open_since', s.open_since,
                    'run_toward', s.run_toward,
                    'run_count', s.run_count,
                    'run_depth', s.run_depth,
                    'run_since', s.run_since,
                    'last_reading_at', s.last_reading_at,
                    'last_usable_at', s.last_usable_at,
                    'resolved_at', s.resolved_at,
                    'last_evaluated_at', s.last_evaluated_at,
                    'open_incident_id', (
                      SELECT i.id FROM public.monitoring_incidents i
                       WHERE i.microgrid_id = s.microgrid_id
                         AND i.detector = s.detector
                         AND i.subject_edge_id IS NOT DISTINCT FROM s.subject_edge_id
                         AND i.subject_device_id IS NOT DISTINCT FROM s.subject_device_id
                         AND i.resolved_at IS NULL)
                  ) ORDER BY s.detector, s.subject_edge_id NULLS FIRST, s.subject_device_id NULLS FIRST)
             FROM public.monitoring_detector_state s
            WHERE s.microgrid_id = o.id), '[]'::JSONB),
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object('detector', r.detector, 'enabled', r.enabled, 'params', r.params) ORDER BY r.detector)
             FROM public.monitoring_rules r
            WHERE r.microgrid_id = o.id), '[]'::JSONB)
    FROM ordered o
   ORDER BY o.attempted NULLS FIRST, o.id;
END;
$$;

-- Header item 5: the job's route calls it with the service role, and no
-- person or client may (an exception to the definer convention, as the
-- lease functions are).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_due(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_monitoring_due(UUID, UUID, INTEGER) TO service_role;

-- ── fn_monitoring_apply ─────────────────────────────────────────────────
-- Header item 4b. _evaluations is a JSON array, one element per state row
-- the evaluation writes:
--   { "detector": text, "subject_edge_id": uuid|null, "subject_device_id": uuid|null,
--     "read_evaluated_at": text|null,          -- as fn_monitoring_due gave it
--     "state": { "open_depth", "open_severity", "open_opened_at", "open_since",
--                "run_toward", "run_count", "run_depth", "run_since",
--                "last_reading_at", "last_usable_at", "resolved_at" },
--     "transition": null | { "kind": "opened"|"escalated"|"resolved",
--                            "severity": "warn"|"critical", "at": time, "since": time,
--                            "facts": object, "incident_id": uuid,
--                            "notice_facts": object } }
-- Times are ISO 8601 text. _labels is { "microgridName", "timeZone" } as the
-- route parsed it. Answers one row.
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

  -- Header item 6: the lease first.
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

  -- Header item 4e: incidents left open from before the plugin was last
  -- turned on end as unchecked, with no notice.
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

    IF v_kind = 'opened' THEN
      INSERT INTO public.monitoring_incidents (
        id, org_id, microgrid_id, detector, subject_edge_id, subject_device_id,
        severity, started_at, opened_at, facts)
      VALUES (
        v_incident, v_org, _microgrid, v_e ->> 'detector', v_edge, v_device,
        v_t ->> 'severity', (v_t ->> 'since')::TIMESTAMPTZ, (v_t ->> 'at')::TIMESTAMPTZ, v_t -> 'facts');
      v_opened := v_opened + 1;
    ELSIF v_kind = 'escalated' THEN
      UPDATE public.monitoring_incidents
         SET severity = v_t ->> 'severity',
             escalated_at = (v_t ->> 'at')::TIMESTAMPTZ,
             facts = v_t -> 'facts'
       WHERE id = v_incident;
      v_escalated := v_escalated + 1;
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
    IF v_notifying THEN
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

  -- Header item 4c: this microgrid was attempted now, state rows or not.
  -- Its attempts row is locked last here, after the state rows above;
  -- fn_monitoring_mark_attempt takes the two the other way round (see the
  -- comment there).
  INSERT INTO public.monitoring_microgrid_attempts AS a (microgrid_id, last_attempt_at)
  VALUES (_microgrid, now())
  ON CONFLICT (microgrid_id) DO UPDATE SET last_attempt_at = GREATEST(now(), a.last_attempt_at);

  RETURN QUERY SELECT 'applied'::TEXT, v_opened, v_escalated, v_resolved, v_unchecked, v_notices;
END;
$$;

-- Header item 5: the job's route calls it with the service role, and no
-- person or client may (an exception to the definer convention, as the
-- lease functions are).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_apply(UUID, UUID, UUID, TIMESTAMPTZ, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_monitoring_apply(UUID, UUID, UUID, TIMESTAMPTZ, JSONB, JSONB) TO service_role;

-- ── fn_monitoring_mark_attempt ──────────────────────────────────────────
-- Header item 4c.
CREATE OR REPLACE FUNCTION public.fn_monitoring_mark_attempt(_worker UUID, _run UUID, _microgrid UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _microgrid IS NULL THEN
    RAISE EXCEPTION 'monitoring_mark_attempt_arguments: a worker, a run and a microgrid'
      USING ERRCODE = '22023', DETAIL = 'monitoring_mark_attempt_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'monitoring-evaluate', _run);

  -- A microgrid that is gone is not recorded (and answers 0), as before.
  INSERT INTO public.monitoring_microgrid_attempts AS a (microgrid_id, last_attempt_at)
  SELECT m.id, now() FROM public.microgrids m WHERE m.id = _microgrid
  ON CONFLICT (microgrid_id) DO UPDATE SET last_attempt_at = GREATEST(now(), a.last_attempt_at);

  -- The microgrid's state rows are locked second, after its attempts row
  -- above: the opposite order to fn_monitoring_apply, which locks the state
  -- rows (FOR UPDATE, then its writes) and the attempts row last. Two calls
  -- for one microgrid could deadlock only if they ran at once. Both are the
  -- job's alone and check their run's lease first (fn_worker_lease_live),
  -- and the lease allows one run of the worker at a time: a new lease needs
  -- the worker row FOR UPDATE, which waits for the FOR SHARE each call holds
  -- to the end of its transaction. Within a run, the job (src/lib/monitoring/
  -- run.ts) calls this one only after fn_monitoring_apply has answered for
  -- the microgrid. If apply's request fails while apply is still running in
  -- the database, the two can meet; Postgres then ends one of them as a
  -- deadlock rather than leaving both waiting, and the run, which has
  -- already counted the microgrid failed for apply's request, logs it. If either comes to be called outside that lease, or
  -- another function writes both tables, take the locks in one order.
  UPDATE public.monitoring_detector_state s
     SET last_attempt_at = GREATEST(now(), s.last_attempt_at)
   WHERE s.microgrid_id = _microgrid;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Header item 5: the job's route calls it with the service role, and no
-- person or client may (an exception to the definer convention, as the
-- lease functions are).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_mark_attempt(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_monitoring_mark_attempt(UUID, UUID, UUID) TO service_role;

-- ── fn_monitoring_retain ────────────────────────────────────────────────
-- Header item 4d.
CREATE OR REPLACE FUNCTION public.fn_monitoring_retain(_worker UUID, _run UUID, _limit INTEGER)
RETURNS TABLE (deleted INTEGER, oldest_eligible_seconds INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_deleted INTEGER;
  v_oldest TIMESTAMPTZ;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _limit IS NULL OR _limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'monitoring_retain_arguments: a worker, a run and a limit of 1 to 1000'
      USING ERRCODE = '22023', DETAIL = 'monitoring_retain_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'monitoring-evaluate', _run);

  WITH doomed AS (
    SELECT i.id
      FROM public.monitoring_incidents i
     WHERE i.resolved_at < now() - interval '400 days'
     ORDER BY i.resolved_at
     LIMIT _limit
       FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.monitoring_incidents i
   USING doomed
   WHERE i.id = doomed.id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  SELECT min(i.resolved_at) INTO v_oldest
    FROM public.monitoring_incidents i
   WHERE i.resolved_at < now() - interval '400 days';

  RETURN QUERY SELECT v_deleted,
    CASE WHEN v_oldest IS NULL THEN NULL
         ELSE floor(extract(epoch FROM now() - (v_oldest + interval '400 days')))::INTEGER END;
END;
$$;

-- Header item 5: the job's route calls it with the service role, and no
-- person or client may (an exception to the definer convention, as the
-- lease functions are).
REVOKE EXECUTE ON FUNCTION public.fn_monitoring_retain(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_monitoring_retain(UUID, UUID, INTEGER) TO service_role;
