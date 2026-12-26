-- Workers: what database jobs and application jobs share (#459, ACM E3;
-- RFC #398 phase 1a, § 2, § 3, § 4.6, § 4.7, § 4.8, § 5).
--
--  1. What this adds: three tables, public.mgm_workers (a named worker,
--     scoped to one job and either one organization or the installation),
--     public.mgm_worker_events (every change made to a worker) and
--     public.mgm_worker_runs (every run of a worker, and the lease an
--     application job's run holds); fn_worker_job_spec, the SQL mirror of
--     WORKER_JOBS (src/lib/runtime/worker-jobs.ts); and fn_worker_run_settle,
--     the one function that records a run's end. Nothing else: the role
--     mgm_worker, its helper worker_can_access_org, the dispatcher and the
--     restore script's grant are E4 (#460); the pause and resume functions
--     and the workers view are E6 (#462); the lease functions are E8 (#464);
--     each job is its own work item (E5 #461, #454's two jobs).
--
--  2. No job yet. WORKER_JOBS is empty, so fn_worker_job_spec answers NULL
--     for every name and the job CHECKs on mgm_workers refuse every row:
--     no worker can exist until a job's migration re-issues
--     fn_worker_job_spec with a WHEN for its job (in the shape described at
--     the function) and adds its WORKER_JOBS entry in the same commit.
--     worker-jobs.test.ts reads the newest migration's fn_worker_job_spec
--     and fails while it and WORKER_JOBS differ in any field.
--
--  3. The job CHECKs call fn_worker_job_spec, so they are judged when a row
--     is written, never again: a later migration that removes a job from the
--     function leaves that job's rows in place, and any later UPDATE of such
--     a row (fn_worker_run_settle's included) then fails the CHECK. A
--     migration that removes a job therefore removes its worker rows first.
--     Deleting a person is such an UPDATE: every user reference here is
--     ON DELETE SET NULL (item 13), so deleting a person rewrites the rows
--     that name them, and once a job is gone while its rows remain, deleting
--     any person those rows name fails the CHECK. The cascade runs as the
--     tables' owner, so it works today, while every row's job exists.
--     A CHECK runs with the writer's privileges, and no API role may execute
--     fn_worker_job_spec; every writer of mgm_workers is the owner (the
--     migrations and the definer functions), so that holds. If an API role
--     is ever granted a write on mgm_workers, revisit (item 5 forbids it).
--
--  4. Read policies (§ 2): one FOR SELECT ... TO authenticated policy on each
--     table. An organization worker is read through
--     user_can_access_org(org_id), an installation worker (a duty) through
--     is_super_admin(). Events and runs are read through their worker, by
--     the same expression on the worker's row inside an EXISTS: one hop on
--     the worker's primary key, with the access decided by the helpers, not
--     a join chain in place of one. If the workers policy changes, change the
--     other two with it (worker_tables.test.ts pins all three). Tenants read
--     nothing: neither helper answers for a tenant row. No policy or grant
--     for anon or mgm_agent: an assistant has no reason to read workers
--     (ADR-008 decision 7: a grant to mgm_agent comes with the pull request
--     that needs it). No helper body changes; the helpers are called, not
--     edited.
--
--  5. Privileges, as the operations tables (20261126190000 item 3): SELECT
--     to authenticated and service_role, every other table privilege revoked
--     from them, and nothing for anon or PUBLIC. No API role writes these
--     tables. The pause and resume functions (E6) and the lease functions
--     (E8) are SECURITY DEFINER and write as the owner. The billing triggers
--     and audit functions trust every role but authenticated and anon (RFC
--     #398 § 3), so never grant a write here to another role either. A later
--     GRANT ... ON ALL TABLES IN SCHEMA public would give the writes back;
--     if one is ever written, revoke them on these three tables again in the
--     same migration. worker_tables.test.ts pins the privileges.
--
--  6. fn_worker_run_settle is executable by NO role (REVOKE from PUBLIC,
--     anon, authenticated and service_role, and no GRANT). This is the
--     exception to CLAUDE.md's SECURITY DEFINER grant convention that RFC
--     #398 § 3 states: its only callers are the dispatcher (E4) and an
--     application job's lease settlement (E8), both running as its owner,
--     postgres, who keeps EXECUTE as owner. A person or a key that could
--     call it could write a run, reset a failure count or end a pause.
--     fn_worker_job_spec is closed the same way; it is SECURITY INVOKER and
--     touches no table.
--
--  7. A pause is active only while paused_until > now() (§ 3, § 4.8), never
--     by paused_at alone. A lapsed pause keeps paused_at set until the next
--     settle, which clears it and records a 'resumed' event with no actor
--     (§ 4.1). E4's helper and dispatcher test the same condition.
--
--  8. The failure limit (§ 4.8). fn_worker_run_settle increments
--     failures_in_a_row for a failed run, resets it for a succeeded one and
--     leaves it for a skipped one. There is no flag column: the workers view
--     (E6) computes the flag when it is read, from failures_in_a_row and
--     the job's failure_limit in fn_worker_job_spec, so a job's limit can
--     change in its migration without rewriting rows. No API role may
--     execute fn_worker_job_spec (item 6), so a SECURITY INVOKER view read
--     by authenticated would be refused: E6 reads the limit through a
--     definer function, or another path that does not grant authenticated
--     EXECUTE on fn_worker_job_spec.
--
--  9. Run records are kept 90 days (§ 4.8). Each settle deletes at most 100
--     of the worker's finished runs that started more than 90 days ago,
--     oldest first, never the run it has just recorded and never an open
--     run (a lease, item 10), whose end is still to be recorded however old
--     it is. A worker records at most one run
--     a settle, so a bound of 100 a call clears any backlog.
--
-- 10. Leases (§ 5, built in E8). An application job's run is a row of
--     mgm_worker_runs that is open (outcome and ended_at NULL) with a
--     lease_expires_at; a database job's run is written finished, with
--     lease_expires_at NULL, by one settle. A worker has at most one open run
--     (mgm_worker_runs_one_open_idx), which makes "a worker holds at most
--     one live lease" a fact of the table; E8's lease function settles an
--     expired open run before it opens another. The run's id is the lease's
--     handle: settle closes an open run only for the worker that owns it.
--     Lock order: settle locks the worker row (FOR UPDATE) and then the run.
--     Anything that locks a worker's runs takes the worker row first, or it
--     can deadlock with a concurrent settle; so E8's lease function locks
--     the worker before it locks or settles an expired run.
--
-- 11. cron_settled_runid on mgm_workers is the watermark E4's dispatcher
--     keeps for settling the pg_cron runs that timed out (#398 phase 0,
--     result 6): the highest cron.job_run_details.runid it has settled.
--     Nothing in this migration reads or writes it.
--
-- 12. Realtime: no table here joins supabase_realtime (agent_role.test.ts
--     fails if one does) until what mgm_agent may receive is decided (#268).
--
-- 13. Users: every user reference is ON DELETE SET NULL. Deleting an
--     organization deletes its workers, and their events and runs, by
--     ON DELETE CASCADE, which runs as the tables' owner. A worker is never
--     deleted otherwise: an organization job ends (ended_at), and a duty
--     never ends (mgm_workers_duty_never_ends, § 4.1).
--
-- 14. Running release: nothing in the release before this one reads these
--     tables, and no row exists until a job's migration, so no cutover.
--
-- 15. Rollback:
--       DROP TABLE IF EXISTS public.mgm_worker_runs, public.mgm_worker_events, public.mgm_workers;
--       DROP FUNCTION IF EXISTS public.fn_worker_run_settle(UUID, TEXT, JSONB, TEXT, UUID, TIMESTAMPTZ);
--       DROP FUNCTION IF EXISTS public.fn_worker_job_spec(TEXT);
--     and empty WORKER_JOBS.
--
-- Idempotent: CREATE ... IF NOT EXISTS, DROP ... IF EXISTS and CREATE OR
-- REPLACE throughout, so a re-run converges on the same state.

-- ── fn_worker_job_spec ──────────────────────────────────────────────────
-- The SQL mirror of WORKER_JOBS: for a job's name, its plugin, scope
-- ('org' or 'installation'), kind ('database' or 'application'), failure
-- limit and while-off behaviour ('run' or 'skip'); every field NULL for a
-- name that is no job. Its schedule, function, statement_timeout, route and
-- time bound stay in WORKER_JOBS and in the job's own migration (its cron
-- entry), since nothing in the database reads them from here.
--
-- A job's migration re-issues this function whole, with one WHEN per job,
-- each in exactly this shape (worker-jobs.test.ts parses it):
--
--   CASE _job
--     WHEN '<job>' THEN
--       plugin := '<plugin>'; scope := '<scope>'; kind := '<kind>';
--       failure_limit := <n>; while_off := '<run|skip>';
--     ELSE NULL;
--   END CASE;
--
-- No job exists yet, so the body has no CASE (PL/pgSQL has no CASE without
-- a WHEN) and every OUT parameter stays NULL.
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
  -- WORKER_JOBS is empty: no WHEN until the first job's migration.
  NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_worker_job_spec(TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- ── public.mgm_workers ──────────────────────────────────────────────────
-- § 2. The worker row is a switch a person flips and the name a run is
-- recorded under, not an authentication (§ 3).

CREATE TABLE IF NOT EXISTS public.mgm_workers (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job                 TEXT NOT NULL,
  scope_type          TEXT NOT NULL,
  org_id              UUID NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  label               TEXT NOT NULL,
  created_by          UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  paused_at           TIMESTAMPTZ NULL,
  paused_by           UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  paused_until        TIMESTAMPTZ NULL,
  ended_at            TIMESTAMPTZ NULL,
  ended_by            UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  failures_in_a_row   INTEGER NOT NULL DEFAULT 0,
  cron_settled_runid  BIGINT NOT NULL DEFAULT 0,

  -- One worker per job and organization, and one per installation job: a
  -- duty's NULL org_id is not repeated (Postgres 15+, the stack runs 17).
  CONSTRAINT mgm_workers_job_org_key UNIQUE NULLS NOT DISTINCT (job, org_id),
  CONSTRAINT mgm_workers_scope_type_known CHECK (scope_type IN ('org', 'installation')),
  CONSTRAINT mgm_workers_org_when_org_scope CHECK ((scope_type = 'org') = (org_id IS NOT NULL)),
  -- Header items 2 and 3.
  CONSTRAINT mgm_workers_job_known CHECK (public.fn_worker_job_spec(job) IS NOT NULL),
  CONSTRAINT mgm_workers_scope_is_job_scope CHECK ((public.fn_worker_job_spec(job)).scope IS NOT DISTINCT FROM scope_type),
  CONSTRAINT mgm_workers_label_shape CHECK (char_length(label) BETWEEN 1 AND 120),
  CONSTRAINT mgm_workers_pause_whole CHECK ((paused_at IS NULL) = (paused_until IS NULL)),
  CONSTRAINT mgm_workers_pause_actor_when_paused CHECK (paused_by IS NULL OR paused_at IS NOT NULL),
  CONSTRAINT mgm_workers_pause_ends_after_start CHECK (paused_until IS NULL OR paused_until > paused_at),
  -- § 4.1: a duty is paused for at most 24 hours.
  CONSTRAINT mgm_workers_duty_pause_bounded CHECK (
    scope_type <> 'installation' OR paused_until IS NULL OR paused_until <= paused_at + interval '24 hours'),
  CONSTRAINT mgm_workers_end_actor_when_ended CHECK (ended_by IS NULL OR ended_at IS NOT NULL),
  CONSTRAINT mgm_workers_ended_after_created CHECK (ended_at IS NULL OR ended_at >= created_at),
  -- § 4.1: nobody may end a duty.
  CONSTRAINT mgm_workers_duty_never_ends CHECK (scope_type <> 'installation' OR ended_at IS NULL),
  CONSTRAINT mgm_workers_failures_not_negative CHECK (failures_in_a_row >= 0),
  CONSTRAINT mgm_workers_cron_runid_not_negative CHECK (cron_settled_runid >= 0)
);

CREATE INDEX IF NOT EXISTS mgm_workers_org_idx ON public.mgm_workers (org_id) WHERE org_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS mgm_workers_created_by_idx ON public.mgm_workers (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS mgm_workers_paused_by_idx ON public.mgm_workers (paused_by) WHERE paused_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS mgm_workers_ended_by_idx ON public.mgm_workers (ended_by) WHERE ended_by IS NOT NULL;

-- ── public.mgm_worker_events ────────────────────────────────────────────
-- § 2: every change made to a worker. actor_user_id is NULL for a
-- migration's creation, for a pause that lapsed (header item 7) and for a
-- person since deleted. paused_until is the end of the pause a 'paused'
-- event set, and only a 'paused' event has one.

CREATE TABLE IF NOT EXISTS public.mgm_worker_events (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id      UUID NOT NULL REFERENCES public.mgm_workers(id) ON DELETE CASCADE,
  action         TEXT NOT NULL,
  actor_user_id  UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  paused_until   TIMESTAMPTZ NULL,
  at             TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT mgm_worker_events_action_known CHECK (action IN ('created', 'enabled', 'paused', 'resumed', 'ended')),
  CONSTRAINT mgm_worker_events_paused_until_when_paused CHECK ((action = 'paused') = (paused_until IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS mgm_worker_events_worker_at_idx ON public.mgm_worker_events (worker_id, at);
CREATE INDEX IF NOT EXISTS mgm_worker_events_actor_idx ON public.mgm_worker_events (actor_user_id) WHERE actor_user_id IS NOT NULL;

-- ── public.mgm_worker_runs ──────────────────────────────────────────────
-- § 4.7, § 4.8, § 5: the attribution record for work with no person. A
-- finished run has an outcome and an end; an open run is an application
-- job's lease (header item 10). counts is the job's own tally (rows ended,
-- deleted, the age of the oldest row still eligible, ...), an object kept
-- small since people read it; error_code is a short code (a job's own, a
-- SQLSTATE, or statement_timeout / cron_failed for a timed-out pg_cron run,
-- phase 0 result 6) and only a failed run has one.

CREATE TABLE IF NOT EXISTS public.mgm_worker_runs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id         UUID NOT NULL REFERENCES public.mgm_workers(id) ON DELETE CASCADE,
  started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at          TIMESTAMPTZ NULL,
  outcome           TEXT NULL,
  counts            JSONB NULL,
  error_code        TEXT NULL,
  lease_expires_at  TIMESTAMPTZ NULL,

  CONSTRAINT mgm_worker_runs_outcome_known CHECK (outcome IN ('succeeded', 'failed', 'skipped')),
  CONSTRAINT mgm_worker_runs_ended_when_outcome CHECK ((outcome IS NULL) = (ended_at IS NULL)),
  CONSTRAINT mgm_worker_runs_open_is_leased CHECK (outcome IS NOT NULL OR lease_expires_at IS NOT NULL),
  CONSTRAINT mgm_worker_runs_ended_after_started CHECK (ended_at IS NULL OR ended_at >= started_at),
  CONSTRAINT mgm_worker_runs_lease_after_start CHECK (lease_expires_at IS NULL OR lease_expires_at > started_at),
  CONSTRAINT mgm_worker_runs_error_when_failed CHECK ((outcome IS NOT DISTINCT FROM 'failed') = (error_code IS NOT NULL)),
  CONSTRAINT mgm_worker_runs_error_code_shape CHECK (error_code IS NULL OR error_code ~ '^[A-Za-z0-9_]{1,64}$'),
  CONSTRAINT mgm_worker_runs_counts_when_ended CHECK (counts IS NULL OR outcome IS NOT NULL),
  CONSTRAINT mgm_worker_runs_counts_is_object CHECK (counts IS NULL OR jsonb_typeof(counts) = 'object'),
  CONSTRAINT mgm_worker_runs_counts_small CHECK (counts IS NULL OR octet_length(counts::text) <= 4096)
);

-- One index serves the worker's last run (scanned backwards) and the
-- 90-day prune, which is per worker and oldest first.
CREATE INDEX IF NOT EXISTS mgm_worker_runs_worker_started_idx ON public.mgm_worker_runs (worker_id, started_at);
-- Header item 10: at most one open run (one live lease) per worker.
CREATE UNIQUE INDEX IF NOT EXISTS mgm_worker_runs_one_open_idx ON public.mgm_worker_runs (worker_id) WHERE outcome IS NULL;

-- ── Privileges, row security, policies ──────────────────────────────────

ALTER TABLE public.mgm_workers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mgm_worker_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mgm_worker_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.mgm_workers, public.mgm_worker_events, public.mgm_worker_runs
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.mgm_workers, public.mgm_worker_events, public.mgm_worker_runs
  TO authenticated, service_role;

-- Header item 4. The three USING expressions say the same thing; change
-- them together.
DROP POLICY IF EXISTS "Staff can read the workers they can access" ON public.mgm_workers;
CREATE POLICY "Staff can read the workers they can access"
  ON public.mgm_workers FOR SELECT TO authenticated
  USING ((scope_type = 'org' AND user_can_access_org(org_id))
      OR (scope_type = 'installation' AND is_super_admin()));

DROP POLICY IF EXISTS "Staff can read the events of workers they can access" ON public.mgm_worker_events;
CREATE POLICY "Staff can read the events of workers they can access"
  ON public.mgm_worker_events FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.mgm_workers w
     WHERE w.id = mgm_worker_events.worker_id
       AND ((w.scope_type = 'org' AND user_can_access_org(w.org_id))
         OR (w.scope_type = 'installation' AND is_super_admin()))));

DROP POLICY IF EXISTS "Staff can read the runs of workers they can access" ON public.mgm_worker_runs;
CREATE POLICY "Staff can read the runs of workers they can access"
  ON public.mgm_worker_runs FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.mgm_workers w
     WHERE w.id = mgm_worker_runs.worker_id
       AND ((w.scope_type = 'org' AND user_can_access_org(w.org_id))
         OR (w.scope_type = 'installation' AND is_super_admin()))));

-- ── fn_worker_run_settle ────────────────────────────────────────────────
-- Records a run's end (§ 4.8, § 5), under a lock on the worker's row, so
-- two settles of one worker take turns and the failure count is never lost:
--   - with _run_id NULL, a database job's run: inserts a finished run,
--     started at _started_at (default: the transaction's start, which is
--     when the dispatcher's run began) and ended now;
--   - with _run_id, an application job's lease: closes that open run of
--     this worker (worker_run_not_open otherwise). _started_at must then be
--     NULL, since the lease recorded the start.
-- Then: failures_in_a_row + 1 for 'failed', 0 for 'succeeded', unchanged for
-- 'skipped' (header item 8); a lapsed pause cleared with a 'resumed' event
-- and no actor (header item 7); at most 100 runs of this worker that
-- started more than 90 days ago deleted (header item 9). Returns the run's
-- id. The table's CHECKs judge the rest (an error code only for a failed
-- run, counts an object, an end after the start).
-- Executable by no role (header item 6).
CREATE OR REPLACE FUNCTION public.fn_worker_run_settle(
  _worker_id UUID,
  _outcome TEXT,
  _counts JSONB DEFAULT NULL,
  _error_code TEXT DEFAULT NULL,
  _run_id UUID DEFAULT NULL,
  _started_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_worker public.mgm_workers%ROWTYPE;
  v_run    UUID;
BEGIN
  IF _worker_id IS NULL OR _outcome IS NULL OR _outcome NOT IN ('succeeded', 'failed', 'skipped')
     OR (_run_id IS NOT NULL AND _started_at IS NOT NULL) THEN
    RAISE EXCEPTION 'worker_run_arguments: a worker, an outcome of succeeded, failed or skipped, and a start only for a run without a lease'
      USING ERRCODE = '22023', DETAIL = 'worker_run_arguments';
  END IF;

  SELECT * INTO v_worker FROM public.mgm_workers WHERE id = _worker_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'worker_not_found: no worker %', _worker_id
      USING ERRCODE = 'P0002', DETAIL = 'worker_not_found';
  END IF;

  IF _run_id IS NULL THEN
    INSERT INTO public.mgm_worker_runs (worker_id, started_at, ended_at, outcome, counts, error_code)
    VALUES (_worker_id, COALESCE(_started_at, now()), clock_timestamp(), _outcome, _counts, _error_code)
    RETURNING id INTO v_run;
  ELSE
    UPDATE public.mgm_worker_runs
       SET ended_at = clock_timestamp(), outcome = _outcome, counts = _counts, error_code = _error_code
     WHERE id = _run_id AND worker_id = _worker_id AND outcome IS NULL
    RETURNING id INTO v_run;
    IF v_run IS NULL THEN
      RAISE EXCEPTION 'worker_run_not_open: run % is not an open run of worker %', _run_id, _worker_id
        USING ERRCODE = '55000', DETAIL = 'worker_run_not_open';
    END IF;
  END IF;

  IF _outcome = 'failed' THEN
    UPDATE public.mgm_workers SET failures_in_a_row = failures_in_a_row + 1 WHERE id = _worker_id;
  ELSIF _outcome = 'succeeded' AND v_worker.failures_in_a_row <> 0 THEN
    UPDATE public.mgm_workers SET failures_in_a_row = 0 WHERE id = _worker_id;
  END IF;

  -- A pause is active only while paused_until > now(); this is its negation
  -- for a worker that has one.
  IF v_worker.paused_at IS NOT NULL AND v_worker.paused_until <= now() THEN
    UPDATE public.mgm_workers SET paused_at = NULL, paused_by = NULL, paused_until = NULL WHERE id = _worker_id;
    INSERT INTO public.mgm_worker_events (worker_id, action, actor_user_id) VALUES (_worker_id, 'resumed', NULL);
  END IF;

  DELETE FROM public.mgm_worker_runs
   WHERE id IN (SELECT r.id FROM public.mgm_worker_runs r
                 WHERE r.worker_id = _worker_id
                   AND r.outcome IS NOT NULL
                   AND r.started_at < now() - interval '90 days'
                   AND r.id <> v_run
                 ORDER BY r.started_at
                 LIMIT 100);

  RETURN v_run;
END;
$$;

-- No GRANT, on purpose (header item 6): executable by its owner alone.
REVOKE EXECUTE ON FUNCTION public.fn_worker_run_settle(UUID, TEXT, JSONB, TEXT, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
