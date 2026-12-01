-- The agent run record (#133, A3-9): what MGM keeps about one assisted run of
-- an investigation, and the reservation that holds the run limits
-- (docs/investigation-evidence.md § 9 and § 10; ADR-009 decisions 5 and 6, as
-- proposed in PR #380). It follows 20261126210000_operation_result.sql.
--
--  1. What this adds: one table, public.operation_agent_runs, read-only to
--     the API roles; one FOR SELECT policy; one type
--     (operation_agent_run_status); two SECURITY DEFINER write functions,
--     fn_operation_agent_run_reserve and fn_operation_agent_run_finish; a pure
--     shape check for the stored trace
--     (fn_operation_agent_run_trace_shape_error); one guard trigger; one
--     index. No existing table, function or policy changes.
--
--  2. What a run is. An operator's session runs the assist loop inside one
--     request (ADR-009 decision 6). It calls reserve before the first model
--     call and finish when the loop ends. A row is one run; an operation has
--     at most one (UNIQUE operation_id), so a second assist of the same
--     investigation is refused before it spends anything.
--
--  3. What the row holds, and never holds. Counts (steps, tool calls),
--     tokens, a cost in micro-units, the latency, the harness id and version,
--     the model/configuration id, an outcome (status), the person who started
--     it, and a trace: an array of events of the closed kinds of
--     src/lib/assistant/harness/trace.ts (a kind, a step number, a registered
--     tool id, a closed code, evidence pointers). It never holds a prompt, a
--     model's text or reasoning, a tool's answer or a credential: every
--     string the trace may hold is a short token from a closed list or a
--     grammar (item 7), and the id columns are tokens too (CHECK
--     constraints). started_by is a user reference and is the row's one
--     personal datum, like operations.created_by; it is read by staff who can
--     read the operation and by no agent role (item 4).
--
--  4. Policy and privileges: as 20261126190000 items 2 to 4, for one table.
--     FOR SELECT TO authenticated, through user_can_access_microgrid; INSERT,
--     UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER and MAINTAIN revoked from
--     authenticated and service_role; anon and PUBLIC hold nothing; SELECT to
--     authenticated and service_role. mgm_agent (#274) holds nothing here and
--     has no policy: a grant to it comes with the pull request that serves a
--     view reading this table to an agent client, and that pull request
--     excludes started_by (ADR-007 decision 6) and moves the lists in
--     agent_role.test.ts in the same commit; until then an agent client reads
--     no run, which fails closed. If a view marked agent: "read" ever reads
--     this table without that, revisit. Tenants read nothing:
--     user_can_access_microgrid grants nothing for tenant rows. A later
--     GRANT ... ON ALL TABLES IN SCHEMA public would give the writes back; if
--     one is ever written, revoke them on this table again in the same
--     migration (operation_agent_runs.test.ts pins the privileges). No FORCE
--     ROW LEVEL SECURITY: the write functions run as postgres and apply the
--     access check themselves.
--
--  5. Write functions: SECURITY DEFINER, owned by postgres, search_path =
--     public, pg_temp, EXECUTE for authenticated alone and revoked from
--     PUBLIC, anon and service_role, for the reasons of 20261126190000 items
--     5 and 6 (their only actor is auth.uid(); a writer with no signed-in
--     person needs its own reviewed design, ADR-007 decision 1). Order of
--     checks: a signed-in caller; the arguments; the operation's row locked
--     FOR UPDATE; user_can_access_microgrid (operations_forbidden, before the
--     plugin is asked, so the caller learns nothing about an organization it
--     cannot reach); the plugin for the operation's organization; then each
--     function's state checks. Each sets lock_timeout to 15 seconds, as
--     capture does, so a stalled transaction refuses a waiter with 55P03
--     (try again) instead of holding it. Refusals raise, with DETAIL the code
--     and the message starting with it, and leave everything as it was:
--       operations_unauthenticated   42501  no signed-in person
--       operation_request_invalid    22023  an argument is NULL or not a token
--       operations_forbidden         42501  no such operation or run, or no access
--       operations_disabled          55000  the plugin is off for the organization
--       operation_not_running        55000  reserve: the operation has ended
--       agent_run_exists             55000  the operation already has its run
--       agent_run_cap_reached        54000  the organization's 24-hour cap
--       agent_run_not_running        55000  finish: the run is not running, or
--                                           its reservation is stale (item 8)
--       (finish also answers operations_forbidden to a caller who did not
--       start the run, item 8)
--     Finish does not refuse a status, a figure or a trace that is out of
--     bounds, invalid or over 16 KiB: it records the run as 'error' with the
--     figures cut to their bounds and an empty trace (item 8), so a malformed
--     finish never costs the record of a run or its slot in the cap.
--
--  6. fn_operation_agent_run_reserve. After the checks of item 5 and a
--     running operation, it takes one transaction-level advisory lock keyed on
--     the organization (hashtextextended('mgm.operation_agent_runs:' || org
--     id, 0)): second, after the operation's row, the order CLAUDE.md states
--     for capture (the row first, any advisory lock second); no function takes
--     this lock before a row, and no other function takes it, so no cycle can
--     form. Under it, it
--       a. expires the organization's stale reservations: runs still
--          'running' whose started_at is at or before now() - c_stale (10
--          minutes) become 'expired', ended_at = now(). The pass takes its
--          rows FOR UPDATE SKIP LOCKED, so it never waits for a finish that
--          holds one (that run is being ended and is not stale to it). The
--          10 minutes are the margin of ADR-009 decision 6: the host's
--          function limit of 300 seconds (the loop's own limit is 120) plus
--          a margin of 300 seconds for a finish that follows the last model
--          call. It is A3-9's choice against that limit. It is wrong if the
--          route's duration limit changes (A3-8 sets it): a stale margin
--          shorter than the limit expires runs still alive, and one far
--          longer holds a crashed run's place; change c_stale in a new
--          migration, with the one in finish;
--       b. refuses a second run for the operation (agent_run_exists), whatever
--          the first run's status;
--       c. counts the organization's runs that started in the last 24 hours,
--          whatever their status (an expired one included, since it very
--          likely spent tokens before it died), and refuses at c_cap or more
--          (agent_run_cap_reached). c_cap is 50, tushabe's number, tuned
--          after the first runs (ADR-009 "Open, with owners"); change it
--          here in a new migration;
--       d. inserts the running row, started_by = auth.uid(), and returns it.
--     The advisory lock is what makes the cap hold: two reserves of one
--     organization run one after the other, so each counts the other's row
--     (operation_agent_runs.test.ts runs them in parallel). Reserves of other
--     organizations do not wait for each other.
--     DECISION, expired rows: an expired reservation counts toward BOTH the
--     cap AND the operation's one run. It counts toward the 24-hour cap
--     because a run that timed out past the margin very likely spent tokens
--     first, so a looping failure (a slow adapter, a duration limit set too
--     low) meets the cap and not an unlimited spend (Hillary's review of
--     PR #386); it occupies the operation's one run, so a crashed run cannot
--     be retried silently on the same investigation: the operator starts a
--     new investigation, which takes a new slot in the cap. The price is that
--     a crash holds an organization's slot for 24 hours. If a retry of an
--     expired run is wanted, that is a change to ADR-009 decision 6's "one
--     assisted run per operation", and to the UNIQUE constraint here.
--     This differs from ADR-009 as proposed in PR #380, which says a crash
--     "neither leaks the cap nor blocks an operation forever" (its
--     Consequences) and lists the record's columns as counts, tokens,
--     milliseconds, cost, the model and configuration version and an outcome
--     (decision 6): here an expired run still counts for the cap and still
--     blocks its operation, and the row also holds a trace (item 7) and
--     started_by (item 3). Those choices are this migration's, to be reviewed
--     with it; until the ADR names them (an amendment in #380, or a change
--     here), a reader of the ADR alone has the older text. Remove this note
--     when the ADR agrees.
--     The expiry is written only when reserve succeeds: a reserve that is
--     refused raises, and a raise rolls its writes back. That changes no
--     answer, since the cap count counts every row whatever its status, the
--     one-run rule reads a stale running row as the expired row it would
--     become, and finish refuses it (item 8).
--     It means a stale row can read 'running' until the next reserve of its
--     organization that succeeds, so a view of runs (A3-10) must read a
--     'running' row older than c_stale as expired. If a pass that always
--     persists is wanted, reserve would have to return its refusal instead of
--     raising it, as capture does for the failures that end an operation.
--
--  7. The trace and its checks. fn_operation_agent_run_trace_shape_error is a
--     pure SECURITY INVOKER function, executable by no API role, as
--     fn_operation_evidence_shape_error is. It returns NULL for a trace of the
--     form of trace.ts's traceEventSchema and a short name for the first check
--     it fails otherwise: an array of at most 32 events (12 step starts, 8
--     tool events and a final one are 21), each an object whose keys are
--     exactly its kind's, a kind from the closed list, a step an integer of 1
--     to 13 written without a fraction (13 because the loop's budget stop
--     before the thirteenth model call is a step-13 event), a tool a lower-case
--     token (TOOL_ID_RE), evidence at most 200 pointers of the grammar of
--     EVIDENCE_POINTER_RE, and the closed code lists. Numbers are held to that
--     range and to a scale of 0 before anything prints them or reads them as
--     text, as the evidence check does (a zero written 0e-16383 prints as
--     16,385 characters); a document whose pg_column_size, its binary form,
--     is over 128 KiB (eight times the bound of 16 KiB) is refused as too
--     large before anything scans it; the stored text's length is counted
--     after the shape check, and over 16384 bytes is too large. A trace that
--     is too large or fails the shape check is never stored: finish records
--     the run as 'error' with an empty trace instead (item 8). The
--     lists mirror src/lib/assistant/harness/trace.ts and budgets.ts
--     (BUDGET_KINDS) and ports.ts (READ_REFUSALS): if a kind, a field or a
--     code is added there, this check changes with it in a new migration (a
--     new kind is stored as nothing until it does: the check refuses it);
--     src/lib/assistant/harness/__tests__/trace-sql-mirror.test.ts fails
--     while the lists differ. The size is an upper bound the harness must fit,
--     not a trim: eight tool events of 200 pointers each would be over 16 KiB,
--     in which case finish records the run as 'error' with an empty trace.
--     A3-8's route records fewer pointers than that (an investigation holds
--     three evidence records and a snapshot's items are few); if a run
--     legitimately needs more, raise the bound here or record a pointer count
--     instead, in a new migration. The trace is not counted in the
--     installation's 40 MiB evidence budget (20261126200000 item 9): it is at
--     most 16 KiB for an operation, deleted with the operation, and held by
--     no writer that counts bytes. If the budget is meant to cover every byte
--     MGM keeps about an investigation, count it there and in result, in a
--     new migration.
--
--  8. fn_operation_agent_run_finish. After the checks of item 5 (the operation
--     is found through the run's operation_id, read without a lock and then
--     the operation's row locked, so it takes the locks in the order of
--     reserve and capture: the operation's row, then the run's) it requires
--     the run to be 'running' and not stale (agent_run_not_running): a
--     finish after expiry is refused whether or not a reserve has written the
--     expiry yet, so the answer does not depend on when the sweep ran.
--     It then requires the caller to be the person who started the run
--     (started_by = auth.uid()): any other staff member who can reach the
--     operation's microgrid, a super admin included, is answered
--     operations_forbidden, as for an unknown run, so a colleague cannot end
--     another's run or write its figures through PostgREST. A run whose
--     starter's account was deleted (started_by is NULL) can be finished by
--     nobody and expires. Judged after the run's state, so a caller learns of
--     the run only what the SELECT policy already shows them.
--     It then checks the status (one of completed, stopped_budget,
--     stopped_cancel, error: 'running' and 'expired' are not written by a
--     caller), each figure against the table's bounds, the trace (item 7).
--     A status, a figure or a trace that fails is NOT refused: raising would
--     roll back the UPDATE and lose the run's cost record and its cap slot
--     together. The run is recorded as 'error', each figure cut to its bounds
--     (below 0 to 0, above the bound to the bound), and an invalid or
--     over-size trace replaced by an empty one, and the row is returned, so
--     the caller sees status 'error' where it asked for another. A valid
--     status and figures with a valid trace are written as given: ended_at =
--     now() and the status. It does
--     NOT require the operation to be running: a person's Cancel ends the
--     operation (O4), and the run that was still in flight must be recorded
--     as stopped_cancel, so the record of what a run cost does not depend on
--     the operation's later state. It still checks access and the plugin: a
--     run finished while the plugin is off is refused, and its reservation
--     expires (writes are refused while the plugin is off, as for a cancel,
--     20261126190000 item 7). If A3-8 comes to need a finish while the plugin
--     is off, that is a change here and to ADR-009 decision 6. Finish takes no
--     advisory lock: a run that leaves 'running' for another status counts for
--     the cap before and after, and its trace is not a counted byte (item 7).
--     Provenance is operator-attested: the figures are the session's,
--     and nothing ties a stored result to a run (ADR-009 decision 6).
--
--  9. Bounds (chosen, not derived; change them here in a new migration).
--     steps at most 12 and tool_calls at most 8: ADR-009 decision 6's starting
--     limits, which src/lib/assistant/harness/budgets.ts leaves to the
--     installation's configuration (A3-3 records them). They are wrong when
--     the installation's budgets are raised past them: a run that spends more
--     is recorded at finish as 'error' with its figures cut to these bounds,
--     so raise these with the budgets. input_tokens and output_tokens at most 10^9 each and
--     cost_micro at most 10^9 (a thousand units of the provider's currency,
--     in millionths): generous sanity bounds, not the run's ceilings, which
--     the harness enforces (ADR-009: the token ceiling and cost cap are set
--     by A3-12 from the first runs). latency_ms at most 300000, the host's
--     function limit; the loop's own limit is 120 seconds. They are CHECK
--     constraints and, for the figures finish takes, constants in finish; the
--     test pins both at and one over.
--
-- 10. The guard trigger (CLAUDE.md, "Column-level write restrictions"): a
--     plain BEFORE UPDATE with no OF <cols> list, because it watches every
--     column; it compares each column, enumerated literally, with IS DISTINCT
--     FROM, so a no-op resend passes. It exempts no role: no API role holds
--     UPDATE, so an exemption would exempt nothing, and the writers left (the
--     two functions and the referential actions) run as postgres, whom the
--     guard exists to hold. Identity (id, the operation, microgrid and
--     organization, the harness and model ids, the start) never changes;
--     started_by may only become NULL (ON DELETE SET NULL); while the status
--     does not change nothing else changes; the one status change is out of
--     'running'. operation_agent_runs.test.ts pins the table's columns and
--     checks that the guard's body compares every one. If an API role is ever
--     granted UPDATE, revisit.
--
-- 11. Retention and deletion (investigation-evidence.md § 8 and § 9). The run
--     goes with its operation: the composite foreign key (the operation's id,
--     microgrid and organization, as operation_evidence has) is ON DELETE
--     CASCADE, which runs as the table's owner, so the retention pass of
--     fn_operation_create (20261126210000 item 9c), the fn_entity_delete_*
--     functions and the organization's cascade need no privilege on this table
--     and are NOT changed. The run's life is the operation's: 90 days after
--     the operation ended. Two things about the pass follow and are left as
--     they are: it does not end a 'running' run when it ends its running
--     operation as expired (the run expires on the next reserve of its
--     organization or is read as expired, item 6, and is deleted with the
--     operation); and its row bound of 200 rows counts an operation and its
--     evidence, not the run, so a pass deletes up to 50 more rows by cascade
--     (one run per operation): 250 at most, still bounded in operations by
--     50. If a run comes to be many per operation, count it in that bound, in
--     a new migration.
--
-- 12. Users: started_by is ON DELETE SET NULL, an update the guard lets
--     through. The operations and users it names are not copied into the
--     trace.
--
-- 13. Restore: the replica-mode load of data.sql fires no trigger, so the
--     guard does not refuse restored rows; CHECK constraints still apply. A
--     run restored as 'running' expires on the next reserve of its
--     organization (item 6) or is read as expired once it is older than
--     c_stale: its figures were never written, so nothing is lost but the
--     figures of a run whose finish had not happened at the backup. Nothing
--     new to re-grant (docs/runbooks/backup-and-restore.md).
--
-- 14. Realtime: the table does not join supabase_realtime until what
--     mgm_agent may receive from it is decided (#268).
--
-- 15. Audit: no audit-log rows; the run records its own starter, as an
--     operation does.
--
-- 16. Running release: nothing reads these objects until A3-8's route calls
--     them, so no cutover is needed.
--
-- 17. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_operation_agent_run_reserve(UUID, TEXT, TEXT, TEXT);
--       DROP FUNCTION IF EXISTS public.fn_operation_agent_run_finish(UUID, TEXT, INTEGER, INTEGER, BIGINT, BIGINT, BIGINT, INTEGER, JSONB);
--       DROP TABLE IF EXISTS public.operation_agent_runs;
--       DROP FUNCTION IF EXISTS public.fn_operation_agent_runs_guard_update();
--       DROP FUNCTION IF EXISTS public.fn_operation_agent_run_trace_shape_error(JSONB);
--       DROP TYPE IF EXISTS public.operation_agent_run_status;
--     and remove the table from the operations plugin's tables in
--     src/lib/plugins/bundled.ts.
--
-- Idempotent: CREATE ... IF NOT EXISTS, DROP ... IF EXISTS and CREATE OR
-- REPLACE throughout, so a re-run converges on the same state.

-- ── Type ────────────────────────────────────────────────────────────────
-- An enum, because its values are only ever added (as operation_status).
-- 'running' is the reservation; 'expired' is written by reserve's pass only.

DO $$ BEGIN
  CREATE TYPE public.operation_agent_run_status AS ENUM (
    'running', 'completed', 'stopped_budget', 'stopped_cancel', 'error', 'expired');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ── public.operation_agent_runs ─────────────────────────────────────────
-- microgrid_id and org_id are the operation's, copied by reserve and kept
-- equal to it by the composite foreign key (the operation_evidence E2 shape),
-- and fixed by the guard. A running or expired row carries no figures and an
-- empty trace; only finish writes them.

CREATE TABLE IF NOT EXISTS public.operation_agent_runs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id     UUID NOT NULL,
  microgrid_id     UUID NOT NULL,
  org_id           UUID NOT NULL,
  harness_id       TEXT NOT NULL,
  harness_version  TEXT NOT NULL,
  model_config_id  TEXT NOT NULL,
  status           public.operation_agent_run_status NOT NULL DEFAULT 'running',
  steps            INTEGER NOT NULL DEFAULT 0,
  tool_calls       INTEGER NOT NULL DEFAULT 0,
  input_tokens     BIGINT NOT NULL DEFAULT 0,
  output_tokens    BIGINT NOT NULL DEFAULT 0,
  cost_micro       BIGINT NOT NULL DEFAULT 0,
  latency_ms       INTEGER NOT NULL DEFAULT 0,
  started_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at         TIMESTAMPTZ NULL,
  started_by       UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  trace            JSONB NOT NULL DEFAULT '[]'::jsonb,

  CONSTRAINT operation_agent_runs_operation_fk
    FOREIGN KEY (operation_id, microgrid_id, org_id)
    REFERENCES public.operations (id, microgrid_id, org_id) ON DELETE CASCADE,
  -- One run per operation (ADR-009 decision 6). Its index also serves the
  -- cascade from operations.
  CONSTRAINT operation_agent_runs_one_per_operation UNIQUE (operation_id),
  -- The tokens of src/lib/operations/evaluation/run-record.ts: a model id
  -- (MODEL_ID) for the harness and the model/configuration, a configuration
  -- version (CONFIG_VERSION) for the harness version. If those change, change
  -- these in a new migration.
  CONSTRAINT operation_agent_runs_harness_id_token
    CHECK (harness_id ~ '^[a-z0-9][a-z0-9._:/-]{0,63}$'),
  CONSTRAINT operation_agent_runs_harness_version_token
    CHECK (char_length(harness_version) <= 64
           AND harness_version ~ '^(?=.*[0-9])[a-z0-9]+([._-][a-z0-9]+){0,4}$'),
  CONSTRAINT operation_agent_runs_model_config_id_token
    CHECK (model_config_id ~ '^[a-z0-9][a-z0-9._:/-]{0,63}$'),
  -- Header item 9: 12 and 8 are ADR-009 decision 6's starting limits.
  CONSTRAINT operation_agent_runs_steps_bounded CHECK (steps BETWEEN 0 AND 12),
  CONSTRAINT operation_agent_runs_tool_calls_bounded CHECK (tool_calls BETWEEN 0 AND 8),
  -- One flat AND, not two BETWEENs joined by AND: Postgres stores the second
  -- as a nested AND and a dump restores it flattened, so the restored schema
  -- would differ from this one (scripts/tests/test_export_restore_e2e.py
  -- compares them). Write a CHECK that joins BETWEENs with AND the same way
  -- if the restore test ever stops comparing definitions.
  CONSTRAINT operation_agent_runs_tokens_bounded
    CHECK (input_tokens >= 0 AND input_tokens <= 1000000000
           AND output_tokens >= 0 AND output_tokens <= 1000000000),
  CONSTRAINT operation_agent_runs_cost_bounded CHECK (cost_micro BETWEEN 0 AND 1000000000),
  CONSTRAINT operation_agent_runs_latency_bounded CHECK (latency_ms BETWEEN 0 AND 300000),
  CONSTRAINT operation_agent_runs_ended_when_not_running CHECK ((status = 'running') = (ended_at IS NULL)),
  CONSTRAINT operation_agent_runs_ended_after_started CHECK (ended_at IS NULL OR ended_at >= started_at),
  -- Only finish writes figures and a trace; a reservation and an expired
  -- reservation hold none.
  CONSTRAINT operation_agent_runs_unfinished_has_no_figures CHECK (
    status NOT IN ('running', 'expired')
    OR (steps = 0 AND tool_calls = 0 AND input_tokens = 0 AND output_tokens = 0
        AND cost_micro = 0 AND latency_ms = 0 AND trace = '[]'::jsonb)),
  CONSTRAINT operation_agent_runs_trace_is_array CHECK (jsonb_typeof(trace) = 'array'),
  -- Judged by name, so this one runs before the array check: it must not
  -- fail with a different error for a trace that is not an array.
  CONSTRAINT operation_agent_runs_trace_events_bounded
    CHECK (jsonb_typeof(trace) <> 'array' OR jsonb_array_length(trace) <= 32)
);

-- Reserve's expiry pass and its 24-hour count both read one organization's
-- runs by start time. No index on started_by (ON DELETE SET NULL scans the
-- table when a user is deleted): the table holds at most the cap a day per
-- organization for 90 days, a few thousand rows, which a scan reads at once.
-- Revisit if the cap is raised by orders of magnitude.
CREATE INDEX IF NOT EXISTS operation_agent_runs_org_started_idx
  ON public.operation_agent_runs (org_id, started_at);

-- ── Privileges, row security, policy ────────────────────────────────────

ALTER TABLE public.operation_agent_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.operation_agent_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.operation_agent_runs TO authenticated, service_role;

DROP POLICY IF EXISTS "Staff can read the agent runs of microgrids they can access" ON public.operation_agent_runs;
CREATE POLICY "Staff can read the agent runs of microgrids they can access"
  ON public.operation_agent_runs FOR SELECT TO authenticated
  USING (user_can_access_microgrid(microgrid_id));

-- ── Guard trigger ───────────────────────────────────────────────────────
-- SECURITY INVOKER, exempting no role (header item 10). A trigger fires
-- without its caller holding EXECUTE on the trigger function, so EXECUTE is
-- revoked from every API role. Refuses with SQLSTATE 55000, a message
-- starting with its code, and DETAIL the code. The columns are enumerated
-- literally; a new column goes into this function in a new migration and into
-- the column pin in operation_agent_runs.test.ts, which fails until both do.

CREATE OR REPLACE FUNCTION public.fn_operation_agent_runs_guard_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Fixed at reservation. started_by may only become NULL (ON DELETE SET NULL).
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
     OR NEW.microgrid_id IS DISTINCT FROM OLD.microgrid_id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.harness_id IS DISTINCT FROM OLD.harness_id
     OR NEW.harness_version IS DISTINCT FROM OLD.harness_version
     OR NEW.model_config_id IS DISTINCT FROM OLD.model_config_id
     OR NEW.started_at IS DISTINCT FROM OLD.started_at
     OR (NEW.started_by IS DISTINCT FROM OLD.started_by AND NEW.started_by IS NOT NULL) THEN
    RAISE EXCEPTION 'operation_agent_run_immutable: a run''s operation, harness, model and start are fixed'
      USING ERRCODE = '55000', DETAIL = 'operation_agent_run_immutable';
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    -- No status change: nothing else changes. That leaves exactly the
    -- ON DELETE SET NULL updates.
    IF NEW.steps IS DISTINCT FROM OLD.steps
       OR NEW.tool_calls IS DISTINCT FROM OLD.tool_calls
       OR NEW.input_tokens IS DISTINCT FROM OLD.input_tokens
       OR NEW.output_tokens IS DISTINCT FROM OLD.output_tokens
       OR NEW.cost_micro IS DISTINCT FROM OLD.cost_micro
       OR NEW.latency_ms IS DISTINCT FROM OLD.latency_ms
       OR NEW.ended_at IS DISTINCT FROM OLD.ended_at
       OR NEW.trace IS DISTINCT FROM OLD.trace THEN
      RAISE EXCEPTION 'operation_agent_run_immutable: a run''s figures change only with its status'
        USING ERRCODE = '55000', DETAIL = 'operation_agent_run_immutable';
    END IF;
  ELSIF OLD.status <> 'running' THEN
    -- The one status change is out of running. Which writer may make which
    -- change is the write functions' job; the CHECK constraints keep the
    -- figures and the end time coherent with the new status.
    RAISE EXCEPTION 'operation_agent_run_transition_refused: a run that is % does not change status', OLD.status
      USING ERRCODE = '55000', DETAIL = 'operation_agent_run_transition_refused';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_operation_agent_runs_guard_update() OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_agent_runs_guard_update() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_operation_agent_runs_guard_update ON public.operation_agent_runs;
CREATE TRIGGER trg_operation_agent_runs_guard_update
  BEFORE UPDATE ON public.operation_agent_runs
  FOR EACH ROW EXECUTE FUNCTION public.fn_operation_agent_runs_guard_update();

-- ── fn_operation_agent_run_trace_shape_error ────────────────────────────
-- Header item 7. Pure: it reads no table, so it needs no privilege and no API
-- role may call it; finish calls it as postgres. Returns the name of the
-- first failed check, NULL when the trace has the form. Each name is stable:
-- operation_agent_runs.test.ts calls it directly and expects them.

CREATE OR REPLACE FUNCTION public.fn_operation_agent_run_trace_shape_error(_trace JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- src/lib/assistant/harness/trace.ts: TOOL_ID_RE, EVIDENCE_POINTER_RE,
  -- TRACE_MAX_POINTERS, TOOL_REFUSALS; budgets.ts BUDGET_KINDS; ports.ts
  -- READ_REFUSALS. Header item 7: if any changes, this changes with it.
  c_tool         CONSTANT TEXT := '^[a-z][a-z0-9_.-]{0,63}$';
  c_pointer      CONSTANT TEXT :=
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(#/items(/[A-Za-z0-9_-]{1,64}){1,5})?$';
  c_max_events   CONSTANT INTEGER := 32;
  c_max_pointers CONSTANT INTEGER := 200;
  -- The loop's last step is 12; a budget stop before a thirteenth is step 13.
  c_max_step     CONSTANT INTEGER := 13;
  c_step_kinds   CONSTANT TEXT[] := ARRAY[
    'step_start', 'aborted', 'gate_denied', 'adapter_failed', 'proposal_invalid', 'proposed_result'];
  c_kinds        CONSTANT TEXT[] := ARRAY[
    'step_start', 'tool_call', 'tool_refused', 'read_refused', 'budget_stop', 'aborted',
    'gate_denied', 'adapter_failed', 'proposal_invalid', 'proposed_result'];
  c_reasons      CONSTANT TEXT[] := ARRAY['unknown_tool', 'arguments_not_accepted'];
  c_codes        CONSTANT TEXT[] := ARRAY[
    'assistant_disabled', 'gate_unavailable', 'not_listed', 'refused_reference', 'output_too_large'];
  c_budgets      CONSTANT TEXT[] := ARRAY['model_calls', 'tool_calls', 'wall_clock', 'tokens', 'cost'];
  v_event JSONB;
  v_kind  TEXT;
  v_keys  TEXT[];
  v_want  TEXT[];
  v_step  NUMERIC;
  v_ptr   JSONB;
BEGIN
  IF _trace IS NULL OR jsonb_typeof(_trace) IS DISTINCT FROM 'array' THEN
    RETURN 'not_an_array';
  END IF;
  IF jsonb_array_length(_trace) > c_max_events THEN
    RETURN 'too_many_events';
  END IF;

  FOR v_event IN SELECT e.value FROM jsonb_array_elements(_trace) e LOOP
    IF jsonb_typeof(v_event) IS DISTINCT FROM 'object' THEN
      RETURN 'event_not_object';
    END IF;
    IF jsonb_typeof(v_event->'kind') IS DISTINCT FROM 'string' OR (v_event->>'kind') <> ALL (c_kinds) THEN
      RETURN 'event_kind';
    END IF;
    v_kind := v_event->>'kind';

    v_want := CASE
      WHEN v_kind = ANY (c_step_kinds) THEN ARRAY['kind', 'step']
      WHEN v_kind = 'tool_call' THEN ARRAY['evidence', 'kind', 'step', 'tool']
      WHEN v_kind = 'tool_refused' THEN ARRAY['kind', 'reason', 'step']
      WHEN v_kind = 'read_refused' THEN ARRAY['code', 'kind', 'step', 'tool']
      ELSE ARRAY['budget', 'kind', 'step']
    END;
    SELECT array_agg(k ORDER BY k) INTO v_keys FROM jsonb_object_keys(v_event) k;
    IF v_keys IS DISTINCT FROM v_want THEN
      RETURN 'event_keys';
    END IF;

    -- The number is read as a number and its range and scale are judged
    -- before anything prints it.
    IF jsonb_typeof(v_event->'step') IS DISTINCT FROM 'number' THEN
      RETURN 'event_step';
    END IF;
    v_step := (v_event->'step')::numeric;
    IF v_step NOT BETWEEN 1 AND c_max_step OR scale(v_step) <> 0 THEN
      RETURN 'event_step';
    END IF;

    IF v_kind IN ('tool_call', 'read_refused') THEN
      IF jsonb_typeof(v_event->'tool') IS DISTINCT FROM 'string' OR (v_event->>'tool') !~ c_tool THEN
        RETURN 'event_tool';
      END IF;
    END IF;

    IF v_kind = 'tool_call' THEN
      IF jsonb_typeof(v_event->'evidence') IS DISTINCT FROM 'array'
         OR jsonb_array_length(v_event->'evidence') > c_max_pointers THEN
        RETURN 'event_evidence';
      END IF;
      FOR v_ptr IN SELECT p.value FROM jsonb_array_elements(v_event->'evidence') p LOOP
        IF jsonb_typeof(v_ptr) IS DISTINCT FROM 'string' OR (v_ptr #>> '{}') !~ c_pointer THEN
          RETURN 'event_evidence';
        END IF;
      END LOOP;
    ELSIF v_kind = 'tool_refused' THEN
      IF jsonb_typeof(v_event->'reason') IS DISTINCT FROM 'string' OR (v_event->>'reason') <> ALL (c_reasons) THEN
        RETURN 'event_reason';
      END IF;
    ELSIF v_kind = 'read_refused' THEN
      IF jsonb_typeof(v_event->'code') IS DISTINCT FROM 'string' OR (v_event->>'code') <> ALL (c_codes) THEN
        RETURN 'event_code';
      END IF;
    ELSIF v_kind = 'budget_stop' THEN
      IF jsonb_typeof(v_event->'budget') IS DISTINCT FROM 'string' OR (v_event->>'budget') <> ALL (c_budgets) THEN
        RETURN 'event_budget';
      END IF;
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.fn_operation_agent_run_trace_shape_error(JSONB) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_agent_run_trace_shape_error(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_operation_agent_run_reserve ──────────────────────────────────────
-- Header item 6. Inserts the running row before the first model call, under
-- the organization's lock, after expiring that organization's stale
-- reservations.

CREATE OR REPLACE FUNCTION public.fn_operation_agent_run_reserve(
  _operation_id    UUID,
  _harness_id      TEXT,
  _harness_version TEXT,
  _model_config_id TEXT
)
RETURNS public.operation_agent_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '15s'
AS $$
DECLARE
  -- Header item 6a: the 300-second host limit plus a 300-second margin.
  c_stale     CONSTANT INTERVAL := INTERVAL '10 minutes';
  -- Header item 6c: assisted runs an organization may start in 24 hours.
  c_cap       CONSTANT INTEGER := 50;
  c_cap_span  CONSTANT INTERVAL := INTERVAL '24 hours';
  -- The table's token CHECKs (run-record.ts's MODEL_ID and CONFIG_VERSION).
  c_id        CONSTANT TEXT := '^[a-z0-9][a-z0-9._:/-]{0,63}$';
  c_version   CONSTANT TEXT := '^(?=.*[0-9])[a-z0-9]+([._-][a-z0-9]+){0,4}$';
  v_uid    UUID := auth.uid();
  v_op     public.operations%ROWTYPE;
  v_count  INTEGER;
  v_row    public.operation_agent_runs%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'operations_unauthenticated: sign in to run the assistant'
      USING ERRCODE = '42501', DETAIL = 'operations_unauthenticated';
  END IF;

  IF _operation_id IS NULL OR _harness_id IS NULL OR _harness_version IS NULL OR _model_config_id IS NULL
     OR _harness_id !~ c_id
     OR char_length(_harness_version) > 64 OR _harness_version !~ c_version
     OR _model_config_id !~ c_id THEN
    RAISE EXCEPTION 'operation_request_invalid: an investigation and a harness, a harness version and a model configuration, each a short token, are required'
      USING ERRCODE = '22023', DETAIL = 'operation_request_invalid';
  END IF;

  -- An unknown operation and one the caller may not access get the same
  -- answer. The lock serializes this reserve with every capture, result and
  -- transition of the operation (and with a finish of its run); after
  -- waiting, the row is read as it then is.
  SELECT o.* INTO v_op
    FROM operations o
   WHERE o.id = _operation_id
     AND user_can_access_microgrid(o.microgrid_id)
     FOR UPDATE OF o;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'operations_forbidden: no such investigation, or no access to it'
      USING ERRCODE = '42501', DETAIL = 'operations_forbidden';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(v_op.org_id, 'operations') THEN
    RAISE EXCEPTION 'operations_disabled: investigations are turned off for this organization'
      USING ERRCODE = '55000', DETAIL = 'operations_disabled';
  END IF;

  IF v_op.status <> 'running' THEN
    RAISE EXCEPTION 'operation_not_running: the investigation is already %', v_op.status
      USING ERRCODE = '55000', DETAIL = 'operation_not_running';
  END IF;

  -- Header item 6: the organization's lock, after the operation's row.
  PERFORM pg_advisory_xact_lock(hashtextextended('mgm.operation_agent_runs:' || v_op.org_id::text, 0));

  -- 6a. A reservation still running past the margin is an expired run.
  WITH stale AS (
    SELECT r.id
      FROM operation_agent_runs r
     WHERE r.org_id = v_op.org_id
       AND r.status = 'running'
       AND r.started_at <= now() - c_stale
     ORDER BY r.started_at, r.id
       FOR UPDATE OF r SKIP LOCKED
  )
  UPDATE operation_agent_runs r
     SET status = 'expired',
         ended_at = now()
    FROM stale s
   WHERE r.id = s.id;

  -- 6b. An expired run still occupies the operation's one run.
  IF EXISTS (SELECT 1 FROM operation_agent_runs r WHERE r.operation_id = v_op.id) THEN
    RAISE EXCEPTION 'agent_run_exists: the investigation already has its assisted run'
      USING ERRCODE = '55000', DETAIL = 'agent_run_exists';
  END IF;

  -- 6c. Every run counts, whatever its status, an expired one included: it
  -- very likely spent tokens before it died (header item 6).
  SELECT count(*)::integer INTO v_count
    FROM operation_agent_runs r
   WHERE r.org_id = v_op.org_id
     AND r.started_at > now() - c_cap_span;

  IF v_count >= c_cap THEN
    RAISE EXCEPTION 'agent_run_cap_reached: the organization has started % assisted runs in the last 24 hours', c_cap
      USING ERRCODE = '54000', DETAIL = 'agent_run_cap_reached';
  END IF;

  INSERT INTO operation_agent_runs
    (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, started_by)
  VALUES
    (v_op.id, v_op.microgrid_id, v_op.org_id, _harness_id, _harness_version, _model_config_id, v_uid)
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

ALTER FUNCTION public.fn_operation_agent_run_reserve(UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_agent_run_reserve(UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_operation_agent_run_reserve(UUID, TEXT, TEXT, TEXT)
  TO authenticated;

-- ── fn_operation_agent_run_finish ───────────────────────────────────────
-- Header item 8. Writes the run's figures and trace and ends it. Does not
-- require the operation to be running.

CREATE OR REPLACE FUNCTION public.fn_operation_agent_run_finish(
  _run_id        UUID,
  _status        TEXT,
  _steps         INTEGER,
  _tool_calls    INTEGER,
  _input_tokens  BIGINT,
  _output_tokens BIGINT,
  _cost_micro    BIGINT,
  _latency_ms    INTEGER,
  _trace         JSONB
)
RETURNS public.operation_agent_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '15s'
AS $$
DECLARE
  -- The same margin as reserve's (header item 6a); change both together.
  c_stale       CONSTANT INTERVAL := INTERVAL '10 minutes';
  -- Header item 9: the table's bounds. 12 and 8 mirror ADR-009 decision 6's
  -- starting limits; wrong once the installation's budgets are raised.
  c_max_steps   CONSTANT INTEGER := 12;
  c_max_calls   CONSTANT INTEGER := 8;
  c_max_tokens  CONSTANT BIGINT := 1000000000;
  c_max_cost    CONSTANT BIGINT := 1000000000;
  c_max_latency CONSTANT INTEGER := 300000;
  -- Header item 7: 16 KiB of stored text, and eight times that as a binary
  -- size above which nothing else is read.
  c_max_trace   CONSTANT INTEGER := 16384;
  c_gate        CONSTANT INTEGER := 131072;
  v_uid     UUID := auth.uid();
  v_opid    UUID;
  v_op      public.operations%ROWTYPE;
  v_run     public.operation_agent_runs%ROWTYPE;
  v_status    TEXT;
  v_trace     JSONB;
  v_steps     INTEGER;
  v_calls     INTEGER;
  v_input     BIGINT;
  v_output    BIGINT;
  v_cost      BIGINT;
  v_latency   INTEGER;
  v_malformed BOOLEAN;
  v_row       public.operation_agent_runs%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'operations_unauthenticated: sign in to record an assisted run'
      USING ERRCODE = '42501', DETAIL = 'operations_unauthenticated';
  END IF;

  IF _run_id IS NULL OR _status IS NULL OR _steps IS NULL OR _tool_calls IS NULL
     OR _input_tokens IS NULL OR _output_tokens IS NULL OR _cost_micro IS NULL
     OR _latency_ms IS NULL OR _trace IS NULL THEN
    RAISE EXCEPTION 'operation_request_invalid: a run, a status, its figures and its trace are required'
      USING ERRCODE = '22023', DETAIL = 'operation_request_invalid';
  END IF;

  -- The operation is found through the run, unlocked, and then locked, so
  -- the locks are taken in the order of reserve and capture: the operation's
  -- row first, the run's second. An unknown run, one the caller may not reach
  -- and one deleted meanwhile get the same answer.
  SELECT r.operation_id INTO v_opid FROM operation_agent_runs r WHERE r.id = _run_id;

  IF v_opid IS NOT NULL THEN
    SELECT o.* INTO v_op
      FROM operations o
     WHERE o.id = v_opid
       AND user_can_access_microgrid(o.microgrid_id)
       FOR UPDATE OF o;
  END IF;

  IF v_opid IS NULL OR NOT FOUND THEN
    RAISE EXCEPTION 'operations_forbidden: no such assisted run, or no access to it'
      USING ERRCODE = '42501', DETAIL = 'operations_forbidden';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(v_op.org_id, 'operations') THEN
    RAISE EXCEPTION 'operations_disabled: investigations are turned off for this organization'
      USING ERRCODE = '55000', DETAIL = 'operations_disabled';
  END IF;

  SELECT r.* INTO v_run FROM operation_agent_runs r WHERE r.id = _run_id FOR UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'operations_forbidden: no such assisted run, or no access to it'
      USING ERRCODE = '42501', DETAIL = 'operations_forbidden';
  END IF;

  -- Header item 8: a stale reservation is an expired run whether or not a
  -- reserve has written that yet. Deliberately not a check of the operation's
  -- state: a cancelled operation's run is still recorded.
  IF v_run.status <> 'running' OR v_run.started_at <= now() - c_stale THEN
    RAISE EXCEPTION 'agent_run_not_running: the assisted run has ended or expired'
      USING ERRCODE = '55000', DETAIL = 'agent_run_not_running';
  END IF;

  -- Header item 8: only the person who started the run ends it. The same
  -- answer as for an unknown run.
  IF v_run.started_by IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'operations_forbidden: no such assisted run, or no access to it'
      USING ERRCODE = '42501', DETAIL = 'operations_forbidden';
  END IF;

  -- Header item 8: nothing below raises. A refusal would roll the UPDATE
  -- back and lose the run's cost record and its cap slot together, so a
  -- status, a figure or a trace that fails is recorded as 'error' with the
  -- figures cut to their bounds and an empty trace.
  v_status  := _status;
  v_trace   := _trace;
  v_steps   := LEAST(GREATEST(_steps, 0), c_max_steps);
  v_calls   := LEAST(GREATEST(_tool_calls, 0), c_max_calls);
  v_input   := LEAST(GREATEST(_input_tokens, 0), c_max_tokens);
  v_output  := LEAST(GREATEST(_output_tokens, 0), c_max_tokens);
  v_cost    := LEAST(GREATEST(_cost_micro, 0), c_max_cost);
  v_latency := LEAST(GREATEST(_latency_ms, 0), c_max_latency);

  v_malformed := _status NOT IN ('completed', 'stopped_budget', 'stopped_cancel', 'error')
    OR v_steps <> _steps OR v_calls <> _tool_calls OR v_input <> _input_tokens
    OR v_output <> _output_tokens OR v_cost <> _cost_micro OR v_latency <> _latency_ms;

  -- A document over the gate is too large whatever it holds, judged before
  -- the shape check scans it or anything prints it (header item 7).
  IF pg_column_size(_trace) > c_gate THEN
    v_malformed := true;
    v_trace := '[]'::jsonb;
  ELSIF fn_operation_agent_run_trace_shape_error(_trace) IS NOT NULL THEN
    v_malformed := true;
    v_trace := '[]'::jsonb;
  -- Only a trace that passed the shape check is printed, so no number in it
  -- prints longer than the check allows.
  ELSIF octet_length(_trace::text) > c_max_trace THEN
    v_malformed := true;
    v_trace := '[]'::jsonb;
  END IF;

  IF v_malformed THEN
    v_status := 'error';
  END IF;

  UPDATE operation_agent_runs
     SET status = v_status::public.operation_agent_run_status,
         steps = v_steps,
         tool_calls = v_calls,
         input_tokens = v_input,
         output_tokens = v_output,
         cost_micro = v_cost,
         latency_ms = v_latency,
         trace = v_trace,
         ended_at = now()
   WHERE id = v_run.id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

ALTER FUNCTION public.fn_operation_agent_run_finish(UUID, TEXT, INTEGER, INTEGER, BIGINT, BIGINT, BIGINT, INTEGER, JSONB) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_agent_run_finish(UUID, TEXT, INTEGER, INTEGER, BIGINT, BIGINT, BIGINT, INTEGER, JSONB)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_operation_agent_run_finish(UUID, TEXT, INTEGER, INTEGER, BIGINT, BIGINT, BIGINT, INTEGER, JSONB)
  TO authenticated;
