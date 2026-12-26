-- The workers view's read, and pausing and resuming a worker (#462, ACM E6;
-- RFC #398 § 4.1, § 4.8, § 4.12, open question 5; ADR-010 decisions 5, 6
-- and 9).
--
--  1. What this adds: three SECURITY DEFINER functions and nothing else.
--       fn_worker_status()                     what the workers view shows
--       fn_worker_pause(_job, _hours, _org_id) pause a worker for 1 to 24 hours
--       fn_worker_resume(_job, _org_id)        end a worker's pause
--     No table, column, policy or grant on a table changes. The view, its
--     page and the two actions are the organization directory's (a core
--     plugin, so the plugin gate never turns them off; § 4.12):
--     src/lib/organization-directory/surface/workers.ts and the routes
--     POST /api/mgm/workers/pause and POST /api/mgm/workers/resume.
--
--  2. A worker is named by its job and its organization, the table's key
--     (mgm_workers_job_org_key, UNIQUE NULLS NOT DISTINCT (job, org_id)),
--     never by its id: _org_id NULL, its default, names the job's duty (its
--     installation worker). A person reads and types a job's name; an id is meaningless
--     to them. The two actions are installation actions (installation:
--     "only") and pass NULL, so through MGM's routes they reach duties
--     only. An organization worker's actions come with the first
--     organization job (RFC #398 § 4.1); the functions already take an
--     organization so that a direct call is refused or allowed by the rule
--     § 4.1 sets for one.
--
--  3. Who may pause or resume (§ 4.1). Each function decides its caller by
--     auth.uid() alone and checks reach itself, before it says whether the
--     worker exists, so an unknown job and one the caller may not reach
--     answer alike to anyone who is not a super admin:
--       a duty (_org_id NULL):    is_super_admin();
--       an organization worker:   user_can_access_org(_org_id), then the
--                                 job's plugin on for the organization
--                                 (mgm_plugin_enabled_for_org, as the
--                                 dispatcher asks it), else 55000
--                                 worker_plugin_disabled.
--     A tenant-only caller passes neither helper, so is refused (42501).
--     The helpers are called, not edited.
--
--  4. A pause lasts 1 to 24 hours from now (§ 4.1; the CHECK
--     mgm_workers_duty_pause_bounded holds a duty to the same 24 hours) and
--     counts only while paused_until > now() (§ 3, § 4.8; the condition E3's
--     settle and E4's helper and dispatcher test). Pausing a worker whose
--     pause is still active changes nothing and answers 'already_paused'
--     with the pause's end: to change the end, resume and pause again. So a
--     second identical send writes nothing (repeat "safe", ADR-006 decision
--     11), and every change of a pause's end is a 'paused' event with its
--     actor. Resuming a worker that is not paused changes nothing and
--     answers 'not_paused'.
--
--  5. A lapsed pause (paused_at set, paused_until <= now()) is cleared by
--     either function as fn_worker_run_settle (20261208120000) clears it:
--     paused_at, paused_by and paused_until set to NULL, and a 'resumed'
--     event with no actor, since no person ended it, stamped when it is
--     cleared (the column's default, now()), as settle stamps it. So the
--     event log stamps a lapsed pause the same way whichever of the three
--     finds it; the pause's own end stays in its 'paused' event's
--     paused_until. If settle is re-issued to stamp the event otherwise,
--     change both functions here with it. A pause after it then records its
--     own 'paused' event; a resume answers 'not_paused', as the worker was
--     not paused.
--
--  6. Every change is a mgm_worker_events row in the same transaction, with
--     the caller as its actor (§ 2, § 4.7); a call that changes nothing
--     writes no row. An event with an actor (the caller's 'paused' or
--     'resumed') is stamped clock_timestamp(), the time of the call, not
--     the transaction's start: a pause that clears a lapsed pause writes the
--     lapsed pause's 'resumed' event at now() (item 5) and its own 'paused'
--     event after it, so the log, read in order of `at`, ends paused, as the
--     worker is. The worker's paused_at and paused_until still count from
--     now(), the time every other check in the call uses, so a 'paused'
--     event's `at` may be a moment after the worker's paused_at.
--
--  7. Lock order (20261208120000 item 10): the pause and resume functions
--     lock the worker row (FOR UPDATE) and touch no run, so a settle or a
--     lease of the same worker waits on, or is waited on by, the one row
--     lock. fn_worker_status takes no lock.
--
--  8. fn_worker_status is how the view reads a job's failure limit:
--     fn_worker_job_spec stays executable by no API role (20261208120000
--     item 8), and this definer function calls it as its owner. It answers
--     one row per worker the caller can read, by the same expression as the
--     tables' read policies (an organization worker through
--     user_can_access_org, a duty through is_super_admin), with only what
--     the view shows: the worker's job, scope, organization, label and
--     creation, its pause, whether it ended, its failures in a row and the
--     job's limit, its newest finished run, the oldest eligible row's age
--     from the newest succeeded run that reports one, and the database's
--     now(), against which the view judges every age, so the application's
--     clock is never compared with the database's. It names no person
--     (paused_by and ended_by are left out).
--
--  9. The oldest eligible row's age is read from a run's counts under the
--     key 'oldest_eligible_seconds', a number of seconds, which a job that
--     keeps a bound by its schedule writes on every succeeded run (RFC #398
--     § 4.11: the retention duty, E5 #461). A job that writes no such key
--     shows none. The function answers the age as reported and the run's
--     end (oldest_eligible_at); the view judges the age at the check, the
--     reported age plus checked_at minus oldest_eligible_at, so a backlog
--     that builds while the worker is paused or skipping still shows, and
--     flags an age over one day (§ 4.11; workers-model.ts). If a job
--     comes to write the age under another key, or needs another limit,
--     change this function and WORKER_JOBS' comment together.
--
-- 10. A worker's schedule is not in the database (fn_worker_job_spec has
--     none; the cron entry has it), so the view takes it from WORKER_JOBS
--     (src/lib/runtime/worker-jobs.ts) for the "no recorded run within three
--     times its schedule's interval" flag (§ 4.8), worked out from the
--     last finished run's end and this function's now().
--
-- 11. Grants. All three decide their caller by auth.uid(), which the
--     service role does not carry, so each REVOKEs EXECUTE FROM PUBLIC,
--     anon and service_role and GRANTs authenticated alone, as the
--     operations write functions and the connected-apps ends do (CLAUDE.md,
--     "Migration conventions — SECURITY DEFINER grants"). Revoking from
--     PUBLIC keeps the assistant's role (mgm_agent) and mgm_worker out.
--     worker_pause_and_view.test.ts pins the grants.
--
-- 12. Refusals, each raised:
--       42501  no signed-in caller, or a worker the caller may not reach;
--       22004  a NULL job, or a NULL number of hours;
--       22023  hours outside 1 to 24, DETAIL 'worker_pause_hours';
--       P0002  no such worker, DETAIL 'worker_not_found' (to a caller who
--              reaches it);
--       55000  an organization worker whose job's plugin is off, DETAIL
--              'worker_plugin_disabled'; an ended worker, DETAIL
--              'worker_ended'.
--
-- 13. Running release: nothing reads these functions before this release,
--     and no worker row exists until a job's migration, so no cutover.
--
-- 14. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_worker_resume(TEXT, UUID);
--       DROP FUNCTION IF EXISTS public.fn_worker_pause(TEXT, INTEGER, UUID);
--       DROP FUNCTION IF EXISTS public.fn_worker_status();
--     with the view, its page, the two actions and their routes.
--
-- Idempotent: CREATE OR REPLACE throughout.

-- ── fn_worker_status ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_worker_status()
RETURNS TABLE (
  worker_id                UUID,
  job                      TEXT,
  scope_type               TEXT,
  org_id                   UUID,
  label                    TEXT,
  created_at               TIMESTAMPTZ,
  paused_at                TIMESTAMPTZ,
  paused_until             TIMESTAMPTZ,
  ended_at                 TIMESTAMPTZ,
  failures_in_a_row        INTEGER,
  failure_limit            INTEGER,
  last_run_started_at      TIMESTAMPTZ,
  last_run_ended_at        TIMESTAMPTZ,
  last_run_outcome         TEXT,
  last_run_error_code      TEXT,
  oldest_eligible_seconds  DOUBLE PRECISION,
  oldest_eligible_at       TIMESTAMPTZ,
  checked_at               TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You do not have permission to read workers.'
      USING ERRCODE = '42501';
  END IF;

  -- The read policies' expression on mgm_workers (20261208120000 item 4);
  -- if it changes there, change it here (header item 8).
  RETURN QUERY
  SELECT w.id,
         w.job,
         w.scope_type,
         w.org_id,
         w.label,
         w.created_at,
         w.paused_at,
         w.paused_until,
         w.ended_at,
         w.failures_in_a_row,
         (public.fn_worker_job_spec(w.job)).failure_limit,
         last_run.started_at,
         last_run.ended_at,
         last_run.outcome,
         last_run.error_code,
         eligible.seconds,
         eligible.at,
         now()
    FROM public.mgm_workers w
    -- The newest finished run, of any outcome (§ 4.8: "no recorded run").
    -- An open run is a lease still running, not a recorded one.
    LEFT JOIN LATERAL (
      SELECT r.started_at, r.ended_at, r.outcome, r.error_code
        FROM public.mgm_worker_runs r
       WHERE r.worker_id = w.id AND r.outcome IS NOT NULL
       ORDER BY r.started_at DESC
       LIMIT 1
    ) last_run ON true
    -- The newest succeeded run's report of the oldest eligible row
    -- (header item 9). A run that reports no such number leaves it NULL.
    LEFT JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(r.counts -> 'oldest_eligible_seconds') = 'number'
                  THEN (r.counts ->> 'oldest_eligible_seconds')::DOUBLE PRECISION END AS seconds,
             CASE WHEN jsonb_typeof(r.counts -> 'oldest_eligible_seconds') = 'number'
                  THEN r.ended_at END AS at
        FROM public.mgm_worker_runs r
       WHERE r.worker_id = w.id AND r.outcome = 'succeeded'
       ORDER BY r.started_at DESC
       LIMIT 1
    ) eligible ON true
   WHERE (w.scope_type = 'org' AND user_can_access_org(w.org_id))
      OR (w.scope_type = 'installation' AND is_super_admin())
   -- Duties ('installation') first, then organization workers.
   ORDER BY w.scope_type, w.job, w.org_id;
END;
$$;

COMMENT ON FUNCTION public.fn_worker_status() IS
  '#462. One row per worker the caller can read (an organization worker through user_can_access_org, a duty through is_super_admin): its job, scope, label, pause, failures in a row and the job''s failure limit (fn_worker_job_spec, which no API role may run), its newest finished run, the oldest eligible row''s age from the newest succeeded run''s counts, and now(). authenticated only.';

-- auth.uid() decides the caller; the service role carries none (header item 11).
REVOKE EXECUTE ON FUNCTION public.fn_worker_status() FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_worker_status() TO authenticated;

-- ── fn_worker_pause ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_worker_pause(_job TEXT, _hours INTEGER, _org_id UUID DEFAULT NULL)
RETURNS TABLE (outcome TEXT, paused_until TIMESTAMPTZ)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_worker public.mgm_workers%ROWTYPE;
  v_until  TIMESTAMPTZ;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You do not have permission to pause this worker.'
      USING ERRCODE = '42501';
  END IF;
  IF _job IS NULL OR _hours IS NULL THEN
    RAISE EXCEPTION 'fn_worker_pause needs a job and a number of hours'
      USING ERRCODE = '22004';
  END IF;
  IF _hours < 1 OR _hours > 24 THEN
    RAISE EXCEPTION 'worker_pause_hours: a pause lasts 1 to 24 hours'
      USING ERRCODE = '22023', DETAIL = 'worker_pause_hours';
  END IF;
  -- Reach before existence (header item 3).
  IF (_org_id IS NULL AND is_super_admin() IS NOT TRUE)
     OR (_org_id IS NOT NULL AND user_can_access_org(_org_id) IS NOT TRUE) THEN
    RAISE EXCEPTION 'You do not have permission to pause this worker.'
      USING ERRCODE = '42501';
  END IF;

  -- The worker row first and alone (header item 7).
  SELECT * INTO v_worker
    FROM public.mgm_workers w
   WHERE w.job = _job AND w.org_id IS NOT DISTINCT FROM _org_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'worker_not_found: no worker of that job here'
      USING ERRCODE = 'P0002', DETAIL = 'worker_not_found';
  END IF;
  IF v_worker.scope_type = 'org'
     AND mgm_plugin_enabled_for_org(v_worker.org_id, (public.fn_worker_job_spec(v_worker.job)).plugin) IS NOT TRUE THEN
    RAISE EXCEPTION 'worker_plugin_disabled: the job''s plugin is turned off for this organization'
      USING ERRCODE = '55000', DETAIL = 'worker_plugin_disabled';
  END IF;
  IF v_worker.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'worker_ended: this worker has ended'
      USING ERRCODE = '55000', DETAIL = 'worker_ended';
  END IF;

  -- An active pause: nothing changes (header item 4).
  IF v_worker.paused_until > now() THEN
    RETURN QUERY SELECT 'already_paused'::TEXT, v_worker.paused_until;
    RETURN;
  END IF;

  -- A lapsed pause is recorded as settle records it (header item 5).
  IF v_worker.paused_at IS NOT NULL THEN
    INSERT INTO public.mgm_worker_events (worker_id, action, actor_user_id)
    VALUES (v_worker.id, 'resumed', NULL);
  END IF;

  v_until := now() + make_interval(hours => _hours);
  UPDATE public.mgm_workers
     SET paused_at = now(), paused_by = auth.uid(), paused_until = v_until
   WHERE id = v_worker.id;
  -- After any lapsed pause's 'resumed' event, stamped now() (header item 6).
  INSERT INTO public.mgm_worker_events (worker_id, action, actor_user_id, paused_until, at)
  VALUES (v_worker.id, 'paused', auth.uid(), v_until, clock_timestamp());

  RETURN QUERY SELECT 'paused'::TEXT, v_until;
END;
$$;

COMMENT ON FUNCTION public.fn_worker_pause(TEXT, INTEGER, UUID) IS
  '#462. Pauses the worker of _job and _org_id (NULL: the job''s duty) for _hours (1 to 24) from now, with a paused event naming the caller: a duty for a super admin, an organization worker for a caller who can access the organization while the job''s plugin is on. An active pause is left as it is (already_paused). authenticated only.';

-- auth.uid() decides the caller; the service role carries none (header item 11).
REVOKE EXECUTE ON FUNCTION public.fn_worker_pause(TEXT, INTEGER, UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_worker_pause(TEXT, INTEGER, UUID) TO authenticated;

-- ── fn_worker_resume ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_worker_resume(_job TEXT, _org_id UUID DEFAULT NULL)
RETURNS TABLE (outcome TEXT)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_worker public.mgm_workers%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You do not have permission to resume this worker.'
      USING ERRCODE = '42501';
  END IF;
  IF _job IS NULL THEN
    RAISE EXCEPTION 'fn_worker_resume needs a job'
      USING ERRCODE = '22004';
  END IF;
  IF (_org_id IS NULL AND is_super_admin() IS NOT TRUE)
     OR (_org_id IS NOT NULL AND user_can_access_org(_org_id) IS NOT TRUE) THEN
    RAISE EXCEPTION 'You do not have permission to resume this worker.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_worker
    FROM public.mgm_workers w
   WHERE w.job = _job AND w.org_id IS NOT DISTINCT FROM _org_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'worker_not_found: no worker of that job here'
      USING ERRCODE = 'P0002', DETAIL = 'worker_not_found';
  END IF;
  IF v_worker.scope_type = 'org'
     AND mgm_plugin_enabled_for_org(v_worker.org_id, (public.fn_worker_job_spec(v_worker.job)).plugin) IS NOT TRUE THEN
    RAISE EXCEPTION 'worker_plugin_disabled: the job''s plugin is turned off for this organization'
      USING ERRCODE = '55000', DETAIL = 'worker_plugin_disabled';
  END IF;
  IF v_worker.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'worker_ended: this worker has ended'
      USING ERRCODE = '55000', DETAIL = 'worker_ended';
  END IF;

  IF v_worker.paused_at IS NULL THEN
    RETURN QUERY SELECT 'not_paused'::TEXT;
    RETURN;
  END IF;

  UPDATE public.mgm_workers
     SET paused_at = NULL, paused_by = NULL, paused_until = NULL
   WHERE id = v_worker.id;

  -- A lapsed pause ended by itself (header item 5); an active one ends now, by the caller.
  IF v_worker.paused_until <= now() THEN
    INSERT INTO public.mgm_worker_events (worker_id, action, actor_user_id)
    VALUES (v_worker.id, 'resumed', NULL);
    RETURN QUERY SELECT 'not_paused'::TEXT;
    RETURN;
  END IF;

  -- The caller's event, stamped at the call (header item 6).
  INSERT INTO public.mgm_worker_events (worker_id, action, actor_user_id, at)
  VALUES (v_worker.id, 'resumed', auth.uid(), clock_timestamp());
  RETURN QUERY SELECT 'resumed'::TEXT;
END;
$$;

COMMENT ON FUNCTION public.fn_worker_resume(TEXT, UUID) IS
  '#462. Ends the pause of the worker of _job and _org_id (NULL: the job''s duty), with a resumed event naming the caller, under the reach rule of fn_worker_pause. A worker that is not paused is left as it is (not_paused); a lapsed pause is cleared with a resumed event and no actor, as fn_worker_run_settle clears one. authenticated only.';

-- auth.uid() decides the caller; the service role carries none (header item 11).
REVOKE EXECUTE ON FUNCTION public.fn_worker_resume(TEXT, UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_worker_resume(TEXT, UUID) TO authenticated;
