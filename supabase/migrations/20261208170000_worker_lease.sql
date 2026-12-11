-- The lease of an application job's run (#464, ACM E8; RFC #398 § 5,
-- phase 4; ADR-010 decisions 2, 3 and 7).
--
--  1. What this adds: three SECURITY DEFINER functions on mgm_worker_runs
--     (20261208120000), and nothing else:
--       - fn_worker_lease(_job, _time_bound_seconds, _org_id), which a worker
--         route calls first: it opens one run of the job's worker, an open
--         row of mgm_worker_runs with a lease_expires_at, or answers why not;
--       - fn_worker_lease_settle(_run_id, _outcome, _counts, _error_code),
--         which the route calls last: it ends that run through
--         fn_worker_run_settle, so an application job's run is recorded, and
--         its failure count kept, exactly as a database job's (§ 4.8);
--       - fn_worker_lease_live(_worker_id, _job, _run_id), the check a job's
--         own worker functions call first, as their owner, to refuse a call
--         that does not name the worker of a live lease and that lease's own
--         run (RFC #454 § 5.4).
--     No job, worker row, route or cron entry: each job brings its own (RFC
--     #454 NTF 2 and MON 5). WORKER_JOBS is still empty, so until a job's
--     migration names one, fn_worker_lease refuses every name.
--
--  2. Grants (RFC #398 open question 1, option (a), decided for #454's two
--     jobs, ADR-010 decision 3). fn_worker_lease and fn_worker_lease_settle
--     REVOKE EXECUTE FROM PUBLIC, anon, authenticated and GRANT service_role
--     alone: their only callers are the worker routes, which hold the
--     service role anyway (a job decrypts a stored credential), and no person
--     or client token may open or end a run. This is an exception to
--     CLAUDE.md's SECURITY DEFINER grant convention, as the operations
--     functions' authenticated-only grant is. fn_worker_lease_live is
--     executable by no role, as fn_worker_run_settle is: its callers are the
--     jobs' own definer functions, running as its owner.
--     The lease records, it does not narrow: every write a job's worker
--     functions make belongs to a recorded run, because each checks
--     fn_worker_lease_live first, but anyone holding the service-role key
--     can open a lease and then write. The key itself stays the boundary, as
--     it is for the payments worker (ADR-010, "Worse, or to watch"). If a
--     job's identity moves to option (b) or (c), revisit these grants.
--
--  3. What a lease is (§ 5, 20261208120000 header item 10). An open run
--     (outcome and ended_at NULL) with a lease_expires_at; a worker has at
--     most one (mgm_worker_runs_one_open_idx), so it holds at most one live
--     lease. fn_worker_lease:
--       a. refuses (22023, DETAIL worker_lease_arguments) a missing job, a
--          time bound outside 1 to 900 seconds, or an organization for an
--          installation job and none for an organization job; and (22023,
--          DETAIL worker_job_not_leasable) a name fn_worker_job_spec does not
--          answer as an application job, so a database job's worker is never
--          leased;
--       b. locks the worker row FOR UPDATE (P0002, DETAIL worker_not_found,
--          when the job has no worker for that scope), before it reads or
--          settles any run row: the lock order of item 10, which
--          fn_worker_run_settle keeps too, so two leases, or a lease and a
--          settle, of one worker take turns and never deadlock;
--       c. answers 'busy', recording nothing, while the worker's open run
--          has a lease_expires_at still in the future (judged by
--          clock_timestamp(), item 6);
--       d. settles an open run whose lease has expired as 'failed' with the
--          error code lease_expired, through fn_worker_run_settle, before
--          anything else: its route stopped, or was stopped, without settling
--          (a function killed at its hosting limit, a crash), and that is a
--          failure of the run;
--       e. answers 'ended' or 'paused' for a worker that is ended or paused
--          (paused_until > now(), 20261208120000 item 7), after recording a
--          'skipped' run through fn_worker_run_settle, as the dispatcher does
--          for a database job (§ 4.8): a paused worker keeps recording runs,
--          so the workers view's "no recorded run" flag is not raised by a
--          pause. A lapsed pause is not a pause: the run is leased, and its
--          settle records the 'resumed' event;
--       f. otherwise inserts the open run, started at clock_timestamp() (item
--          6), with a lease that ends the time bound plus 60 seconds later,
--          and answers 'leased' with its id. The lease outlives the run's
--          time bound (§ 5) by the margin a route needs to settle after its
--          last step; a route still working past it finds its run settled as
--          expired and its settle refused (worker_run_not_open).
--     The time bound comes from the caller, from WORKER_JOBS
--     (src/lib/runtime/worker-jobs.ts), since fn_worker_job_spec does not
--     carry it (20261208120000, at that function). The bound of 900 seconds
--     is a sanity limit on the argument, not a job's bound.
--
--  4. fn_worker_lease_settle ends the run it names, whatever the time, as
--     long as it is still open: a settle that comes after the lease expired
--     but before another lease settled it is still the run's own record. It
--     reads the run's worker without a lock and leaves every lock to
--     fn_worker_run_settle (worker row, then run), so it keeps item 10's
--     order. A run that is not open, or not a run, is refused with 55000 and
--     DETAIL worker_run_not_open, and a bad outcome with 22023 and DETAIL
--     worker_run_arguments, both from fn_worker_run_settle.
--
--  5. fn_worker_lease_live(_worker_id, _job, _run_id) returns _run_id while
--     that run is the worker's open run and its lease has not expired (judged
--     by clock_timestamp(), item 6), or raises 55000 with DETAIL
--     worker_lease_not_live when the worker is not the job's, the run is not
--     the worker's, or the run is settled or its lease has expired. It names
--     the run, not only the worker, so a route still working after its lease
--     ran out is refused even once the next lease has opened a new run of
--     the same worker: its writes are never
--     recorded against a run it does not hold. The route passes the run id
--     it leased (request.worker.runId, src/lib/runtime/worker.ts). It takes
--     the worker row FOR SHARE, so a settle or a new lease of that worker
--     (FOR UPDATE) waits until the calling job function's transaction ends:
--     a write that passed the check is recorded inside its run. A job
--     function calls it before it locks rows of its own, or it can deadlock
--     with a settle. It does not read the pause: a pause takes effect at the
--     next run (ADR-010 decision 5), and a run already leased finishes within
--     its time bound.
--
--  6. Which clock judges a lease. now() is the start of the transaction, so a
--     call that waited on the worker row's lock (a lease behind a settle, a
--     live check behind a new lease), or that comes late in a long
--     transaction, would judge a lease as of a moment earlier than the one it
--     runs at, and a live check could pass a write made after the lease
--     ended. Both functions therefore judge expiry by
--     clock_timestamp(), read after they hold the worker row: the live check
--     refuses a lease that has ended by the time it runs, and fn_worker_lease
--     agrees with it at every moment, so a lease it answers 'busy' for is one
--     the live check still passes and one it settles as expired is one the
--     live check refuses. fn_worker_lease also stamps the run it opens by
--     clock_timestamp(), so a lease granted after a wait still runs its whole
--     time bound and margin. The pause stays judged by now(), as
--     20261208120000 item 7 defines it and as fn_worker_run_settle judges it
--     in the same transaction (item 3e's skipped run, the 'resumed' event at
--     a settle), so a lease and the settle it calls agree on it; a pause
--     takes effect per run, not per write (item 5). If fn_worker_run_settle's
--     pause judgement moves to clock_timestamp(), move item 3e's with it.
--     fn_notifying_enqueue (20261208150000 item 6) keeps its own live-lease
--     check by now(), and a merged migration is not edited; its one caller
--     will be MON 5's fn_monitoring_apply, which calls fn_worker_lease_live
--     first in the same transaction (item 1, RFC #454 § 5.4), so the clock's
--     judgement governs. If fn_notifying_enqueue gains a caller that does
--     not, re-issue its check by clock_timestamp() in a new migration.
--
--  7. Running release: nothing calls these functions until a job's route
--     ships, and no worker row exists until a job's migration, so no cutover.
--
--  8. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_worker_lease_live(UUID, TEXT, UUID);
--       DROP FUNCTION IF EXISTS public.fn_worker_lease_settle(UUID, TEXT, JSONB, TEXT);
--       DROP FUNCTION IF EXISTS public.fn_worker_lease(TEXT, INTEGER, UUID);
--     and remove src/lib/runtime/worker-lease.ts's callers first.
--
-- Idempotent: CREATE OR REPLACE throughout, so a re-run converges on the
-- same state.

-- ── fn_worker_lease ─────────────────────────────────────────────────────
-- Header item 3. Granted to service_role alone (header item 2).
CREATE OR REPLACE FUNCTION public.fn_worker_lease(
  _job TEXT,
  _time_bound_seconds INTEGER,
  _org_id UUID DEFAULT NULL
)
RETURNS TABLE (status TEXT, run_id UUID, worker_id UUID, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_spec    RECORD;
  v_worker  public.mgm_workers%ROWTYPE;
  v_open    public.mgm_worker_runs%ROWTYPE;
  v_run     UUID;
  v_start   TIMESTAMPTZ;
  v_expires TIMESTAMPTZ;
BEGIN
  IF _job IS NULL OR _time_bound_seconds IS NULL OR _time_bound_seconds NOT BETWEEN 1 AND 900 THEN
    RAISE EXCEPTION 'worker_lease_arguments: a job and a time bound of 1 to 900 seconds'
      USING ERRCODE = '22023', DETAIL = 'worker_lease_arguments';
  END IF;

  SELECT * INTO v_spec FROM public.fn_worker_job_spec(_job);
  IF v_spec.kind IS DISTINCT FROM 'application' THEN
    RAISE EXCEPTION 'worker_job_not_leasable: % is not an application job', _job
      USING ERRCODE = '22023', DETAIL = 'worker_job_not_leasable';
  END IF;
  IF (v_spec.scope = 'org') IS DISTINCT FROM (_org_id IS NOT NULL) THEN
    RAISE EXCEPTION 'worker_lease_arguments: an organization exactly when the job is an organization job'
      USING ERRCODE = '22023', DETAIL = 'worker_lease_arguments';
  END IF;

  -- Header item 3b: the worker row before any run row.
  SELECT * INTO v_worker
    FROM public.mgm_workers w
   WHERE w.job = _job AND w.org_id IS NOT DISTINCT FROM _org_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'worker_not_found: no worker for job %', _job
      USING ERRCODE = 'P0002', DETAIL = 'worker_not_found';
  END IF;

  SELECT * INTO v_open
    FROM public.mgm_worker_runs r
   WHERE r.worker_id = v_worker.id AND r.outcome IS NULL;
  IF FOUND THEN
    -- Header items 3c and 6: the clock, read now that the worker row is held.
    IF v_open.lease_expires_at > clock_timestamp() THEN
      RETURN QUERY SELECT 'busy'::TEXT, NULL::UUID, v_worker.id, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    -- Header item 3d.
    PERFORM public.fn_worker_run_settle(v_worker.id, 'failed', NULL, 'lease_expired', v_open.id);
    SELECT * INTO v_worker FROM public.mgm_workers w WHERE w.id = v_worker.id;
  END IF;

  -- Header item 3e; the pause is judged by now() (header item 6).
  IF v_worker.ended_at IS NOT NULL OR v_worker.paused_until > now() THEN
    v_run := public.fn_worker_run_settle(v_worker.id, 'skipped');
    RETURN QUERY SELECT CASE WHEN v_worker.ended_at IS NOT NULL THEN 'ended' ELSE 'paused' END::TEXT,
                        v_run, v_worker.id, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  -- Header items 3f and 6.
  v_start := clock_timestamp();
  INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at)
  VALUES (v_worker.id, v_start, v_start + make_interval(secs => _time_bound_seconds + 60))
  RETURNING id, lease_expires_at INTO v_run, v_expires;

  RETURN QUERY SELECT 'leased'::TEXT, v_run, v_worker.id, v_expires;
END;
$$;

-- Header item 2: the worker routes call it with the service role, and no
-- person or client may open a run.
REVOKE EXECUTE ON FUNCTION public.fn_worker_lease(TEXT, INTEGER, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_worker_lease(TEXT, INTEGER, UUID) TO service_role;

-- ── fn_worker_lease_settle ──────────────────────────────────────────────
-- Header item 4. Granted to service_role alone (header item 2).
CREATE OR REPLACE FUNCTION public.fn_worker_lease_settle(
  _run_id UUID,
  _outcome TEXT,
  _counts JSONB DEFAULT NULL,
  _error_code TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_worker UUID;
BEGIN
  IF _run_id IS NULL THEN
    RAISE EXCEPTION 'worker_run_arguments: a run to settle'
      USING ERRCODE = '22023', DETAIL = 'worker_run_arguments';
  END IF;

  -- No lock here: fn_worker_run_settle locks the worker row, then closes the
  -- run only while it is open (header item 4).
  SELECT r.worker_id INTO v_worker FROM public.mgm_worker_runs r WHERE r.id = _run_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'worker_run_not_open: no run %', _run_id
      USING ERRCODE = '55000', DETAIL = 'worker_run_not_open';
  END IF;

  RETURN public.fn_worker_run_settle(v_worker, _outcome, _counts, _error_code, _run_id);
END;
$$;

-- Header item 2: the worker routes call it with the service role, and no
-- person or client may end a run.
REVOKE EXECUTE ON FUNCTION public.fn_worker_lease_settle(UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_worker_lease_settle(UUID, TEXT, JSONB, TEXT) TO service_role;

-- ── fn_worker_lease_live ────────────────────────────────────────────────
-- Header item 5. Executable by no role: a job's own definer functions call
-- it as their owner.
CREATE OR REPLACE FUNCTION public.fn_worker_lease_live(
  _worker_id UUID,
  _job TEXT,
  _run_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run UUID;
BEGIN
  PERFORM 1 FROM public.mgm_workers w WHERE w.id = _worker_id AND w.job = _job FOR SHARE;
  IF FOUND THEN
    SELECT r.id INTO v_run
      FROM public.mgm_worker_runs r
     WHERE r.id = _run_id AND r.worker_id = _worker_id
       AND r.outcome IS NULL AND r.lease_expires_at > clock_timestamp();  -- header item 6
  END IF;
  IF v_run IS NULL THEN
    RAISE EXCEPTION 'worker_lease_not_live: run % is not a live lease of worker % for job %', _run_id, _worker_id, _job
      USING ERRCODE = '55000', DETAIL = 'worker_lease_not_live';
  END IF;
  RETURN v_run;
END;
$$;

-- No GRANT, on purpose (header item 2): executable by its owner alone.
REVOKE EXECUTE ON FUNCTION public.fn_worker_lease_live(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
