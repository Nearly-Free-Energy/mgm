/**
 * worker_lease.test.ts (migration 20261208170000)
 *
 * The lease of an application job's run (#464, ACM E8; RFC #398 § 5),
 * against a live local Supabase:
 *   - fn_worker_lease: one live lease per worker, `busy` while it is live
 *     (recording nothing), an expired lease settled as failed before a new
 *     one opens, a paused or ended worker answered with a recorded skipped
 *     run and no lease, a lapsed pause leased, and the arguments it refuses;
 *   - fn_worker_lease_settle: ends the run it names once, through
 *     fn_worker_run_settle (the failure count, a lapsed pause's event);
 *   - fn_worker_lease_live: the named run while it is the named worker's
 *     live lease of the job, or a refusal, a run whose lease expired after
 *     the next lease opened a new run included;
 *   - the clock: the lease and the live check judge expiry by
 *     clock_timestamp(), not by now(), the transaction's start, so a call in
 *     a transaction that began before a lease ended is judged at the moment
 *     it runs, and a lease opened late in a transaction is stamped from then;
 *   - definitions and privileges: all three SECURITY DEFINER, owned by
 *     postgres, search_path pinned; the lease and its settle executable by
 *     service_role alone, the live check by no role; the worker row locked
 *     before any run row; and through the database API, anon, a signed-in
 *     person and an agent token refused all three, the service role refused
 *     the live check.
 *
 * fn_worker_job_spec answers only for WORKER_JOBS' jobs (notifying-deliver,
 * monitoring-evaluate and erpnext-sync, from 20261209130000, 20261209140000
 * and 20261215100000), whose workers this suite leaves alone, so
 * fn_worker_lease refuses every other name and no other worker row can be
 * written. Every case that needs a worker therefore runs as the
 * database owner in one PL/pgSQL block that re-issues fn_worker_job_spec to
 * answer for this run's test jobs (`test-lease-…-<stamp>-…`), writes its
 * workers (and, for an organization job, its organization), calls the
 * functions, and ends by raising its report, so nothing it did, the
 * re-issued function included, is kept or seen by another session. This is
 * worker_tables.test.ts's approach without its committed fixtures: no case
 * here needs a row the database API reads, so nothing is committed. The
 * API cases need no worker: a refusal by privilege comes before any row is
 * read, and the service role's calls are answered by the functions' own
 * refusals of an unknown job and an unknown run, which shows it may execute
 * them.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  runAsDatabaseOwner,
  clientAs,
  mintAgentJwt,
  mintUserJwt,
  LOCAL_SUPABASE_URL,
  testAnonKey,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[worker_lease] SKIP_RLS_TESTS=1 — skipping suite.");
}

const STAMP = Date.now();

/** Test jobs: an installation application job (a duty), an organization application job and a database duty. */
const dutyJob = (suffix: string) => `test-lease-duty-${STAMP}-${suffix}`;
const orgJob = (suffix: string) => `test-lease-org-${STAMP}-${suffix}`;
const dbJob = (suffix: string) => `test-lease-db-${STAMP}-${suffix}`;

/** fn_worker_job_spec answering for this run's test jobs (see the file's comment). */
const TEST_SPEC = `
CREATE OR REPLACE FUNCTION public.fn_worker_job_spec(
  _job TEXT, OUT plugin TEXT, OUT scope TEXT, OUT kind TEXT, OUT failure_limit INTEGER, OUT while_off TEXT)
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $spec$
BEGIN
  IF _job LIKE 'test-lease-duty-${STAMP}-%' THEN
    plugin := 'operations'; scope := 'installation'; kind := 'application'; failure_limit := 3; while_off := 'skip';
  ELSIF _job LIKE 'test-lease-org-${STAMP}-%' THEN
    plugin := 'operations'; scope := 'org'; kind := 'application'; failure_limit := 3; while_off := 'skip';
  ELSIF _job LIKE 'test-lease-db-${STAMP}-%' THEN
    plugin := 'operations'; scope := 'installation'; kind := 'database'; failure_limit := 3; while_off := 'run';
  END IF;
END;
$spec$`;

interface StepResult {
  ok: boolean;
  sqlstate?: string;
  detail?: string | null;
  message?: string;
}

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[worker_lease] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

/**
 * Runs PL/pgSQL as the owner with the test jobs known, in a block that always
 * ends by raising its report (so nothing it did is kept), and returns the
 * report. `body` adds to `v_res` (jsonb); `declare` adds variables.
 */
function ownerReport<T>(body: string, declare = ""): T {
  const result = runAsDatabaseOwner(
    [
      "DO $report$",
      `DECLARE v_res jsonb := '{}'; v_state text; v_detail text; v_msg text; ${declare}`,
      "BEGIN",
      `EXECUTE $ddl$${TEST_SPEC}$ddl$;`,
      body,
      "  RAISE EXCEPTION 'REPORT|%', v_res;",
      "END",
      "$report$",
    ].join("\n"),
  );
  const match = /REPORT\|(.*)/.exec(result.output);
  if (!match) throw new Error(`[worker_lease] owner report failed: ${result.output}`);
  return JSON.parse(match[1]) as T;
}

/** PL/pgSQL that runs `sql` in a sub-transaction and records how it ended in `v_res` under `name`. */
function step(name: string, sql: string): string {
  return [
    "  BEGIN",
    `    ${sql};`,
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', true));`,
    "  EXCEPTION WHEN OTHERS THEN",
    "    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_detail = PG_EXCEPTION_DETAIL, v_msg = MESSAGE_TEXT;",
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', false, 'sqlstate', v_state, 'detail', v_detail, 'message', v_msg));`,
    "  END;",
  ].join("\n");
}

/** PL/pgSQL that creates worker `v_w`, a duty of `job`, with an optional pause (paused_at, paused_until). */
const newDuty = (job: string, pause = "NULL, NULL") =>
  `v_w := gen_random_uuid();
   INSERT INTO public.mgm_workers (id, job, scope_type, org_id, label, paused_at, paused_until)
     VALUES (v_w, '${job}', 'installation', NULL, 'Lease test', ${pause});`;

/** PL/pgSQL that calls fn_worker_lease with `args` and records its row under `name` in `v_res`, keeping it in `v_row`. */
const lease = (name: string, args: string) =>
  `SELECT l.* INTO v_row FROM public.fn_worker_lease(${args}) l;
   v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('status', v_row.status, 'run', v_row.run_id IS NOT NULL,
     'worker', v_row.worker_id = v_w,
     'lease_seconds', EXTRACT(EPOCH FROM v_row.expires_at - (SELECT r.started_at FROM public.mgm_worker_runs r WHERE r.id = v_row.run_id))));`;

/** The runs of worker `v_w`, oldest first, as v_res[name]. */
const runsOf = (name: string) =>
  `v_res := v_res || jsonb_build_object('${name}', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'outcome', r.outcome, 'error_code', r.error_code, 'counts', r.counts, 'open', r.outcome IS NULL,
      'leased', r.lease_expires_at IS NOT NULL) ORDER BY r.started_at, r.ended_at NULLS LAST), '[]')
    FROM public.mgm_worker_runs r WHERE r.worker_id = v_w));`;

const failuresOf = (name: string) =>
  `v_res := v_res || jsonb_build_object('${name}', (SELECT failures_in_a_row FROM public.mgm_workers WHERE id = v_w));`;

function anonClient(): SupabaseClient {
  return createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false, autoRefreshToken: false } });
}

function expectApiRoleRefused(error: { code?: string; message?: string } | null, what: string): void {
  expect(error, what).not.toBeNull();
  expect(
    error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
    `${what}: ${error?.code} ${error?.message}`,
  ).toBe(true);
}

desc("20261208170000_worker_lease.sql", { timeout: 120_000 }, () => {
  it("the environment is ready", async () => {
    await assertEnvironmentReady();
  });

  // ── fn_worker_lease ────────────────────────────────────────────────────

  it("leases one run, with a lease that outlives the time bound by 60 seconds, and answers busy, recording nothing, while it is live", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        newDuty(dutyJob("one")),
        lease("first", `'${dutyJob("one")}', 30`),
        "v_first := v_row.run_id;",
        "v_res := v_res || jsonb_build_object('first_run', (SELECT jsonb_build_object('worker', r.worker_id = v_w, 'open', r.outcome IS NULL, 'started_in_call', r.started_at >= now() AND r.started_at <= clock_timestamp(), 'lease_seconds', EXTRACT(EPOCH FROM r.lease_expires_at - r.started_at)) FROM public.mgm_worker_runs r WHERE r.id = v_first));",
        lease("second", `'${dutyJob("one")}', 30`),
        lease("third", `'${dutyJob("one")}', 600`),
        runsOf("runs"),
        failuresOf("failures"),
      ].join("\n"),
      "v_w uuid; v_row record; v_first uuid;",
    );
    expect(r.first).toEqual({ status: "leased", run: true, worker: true, lease_seconds: 90 });
    expect(r.first_run).toEqual({ worker: true, open: true, started_in_call: true, lease_seconds: 90 });
    const busy = { status: "busy", run: false, worker: true, lease_seconds: null };
    expect(r.second).toEqual(busy);
    expect(r.third).toEqual(busy);
    expect(r.runs).toEqual([{ outcome: null, error_code: null, counts: null, open: true, leased: true }]);
    expect(r.failures).toBe(0);
  });

  it("settles an expired lease as failed with lease_expired, then opens a new one", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        newDuty(dutyJob("expired")),
        "INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at) VALUES (v_w, now() - interval '10 minutes', now() - interval '1 minute');",
        `SELECT l.* INTO v_row FROM public.fn_worker_lease('${dutyJob("expired")}', 30) l;`,
        "v_res := v_res || jsonb_build_object('status', v_row.status);",
        runsOf("runs"),
        failuresOf("failures"),
        "v_res := v_res || jsonb_build_object('new_is_open', (SELECT r.outcome IS NULL FROM public.mgm_worker_runs r WHERE r.id = v_row.run_id));",
      ].join("\n"),
      "v_w uuid; v_row record;",
    );
    expect(r.status).toBe("leased");
    expect(r.runs).toEqual([
      { outcome: "failed", error_code: "lease_expired", counts: null, open: false, leased: true },
      { outcome: null, error_code: null, counts: null, open: true, leased: true },
    ]);
    expect(r.failures).toBe(1);
    expect(r.new_is_open).toBe(true);
  });

  it("answers a paused worker 'paused' with a recorded skipped run and no lease, leaves its failure count, and leases a lapsed pause", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        newDuty(dutyJob("paused"), "now() - interval '1 hour', now() + interval '1 hour'"),
        "UPDATE public.mgm_workers SET failures_in_a_row = 2 WHERE id = v_w;",
        `SELECT l.* INTO v_row FROM public.fn_worker_lease('${dutyJob("paused")}', 30) l;`,
        "v_res := v_res || jsonb_build_object('paused', jsonb_build_object('status', v_row.status, 'run_is_skipped', (SELECT r.outcome = 'skipped' FROM public.mgm_worker_runs r WHERE r.id = v_row.run_id), 'expires', v_row.expires_at));",
        runsOf("paused_runs"),
        failuresOf("paused_failures"),
        newDuty(dutyJob("lapsed"), "now() - interval '2 hours', now() - interval '1 minute'"),
        `SELECT l.* INTO v_row FROM public.fn_worker_lease('${dutyJob("lapsed")}', 30) l;`,
        "v_res := v_res || jsonb_build_object('lapsed', v_row.status);",
        "PERFORM public.fn_worker_lease_settle(v_row.run_id, 'succeeded');",
        "v_res := v_res || jsonb_build_object('lapsed_events', (SELECT jsonb_agg(e.action) FROM public.mgm_worker_events e WHERE e.worker_id = v_w),",
        "  'lapsed_cleared', (SELECT paused_at IS NULL AND paused_until IS NULL FROM public.mgm_workers WHERE id = v_w));",
      ].join("\n"),
      "v_w uuid; v_row record;",
    );
    expect(r.paused).toEqual({ status: "paused", run_is_skipped: true, expires: null });
    expect(r.paused_runs).toEqual([{ outcome: "skipped", error_code: null, counts: null, open: false, leased: false }]);
    expect(r.paused_failures).toBe(2);
    expect(r.lapsed).toBe("leased");
    expect(r.lapsed_events).toEqual(["resumed"]);
    expect(r.lapsed_cleared).toBe(true);
  });

  it("answers busy, recording nothing, for a paused worker whose earlier lease is still live", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        newDuty(dutyJob("busy-paused")),
        `PERFORM public.fn_worker_lease('${dutyJob("busy-paused")}', 30);`,
        "UPDATE public.mgm_workers SET paused_at = now(), paused_until = now() + interval '1 hour' WHERE id = v_w;",
        `SELECT l.* INTO v_row FROM public.fn_worker_lease('${dutyJob("busy-paused")}', 30) l;`,
        "v_res := v_res || jsonb_build_object('status', v_row.status);",
        runsOf("runs"),
      ].join("\n"),
      "v_w uuid; v_row record;",
    );
    expect(r.status).toBe("busy");
    expect(r.runs).toEqual([{ outcome: null, error_code: null, counts: null, open: true, leased: true }]);
  });

  it("leases an organization job's worker for its own organization only, and answers an ended one 'ended' with a recorded skipped run", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        "v_org := gen_random_uuid(); v_org2 := gen_random_uuid();",
        "INSERT INTO public.organizations (id, name) VALUES (v_org, 'Lease org " + STAMP + "'), (v_org2, 'Lease org 2 " + STAMP + "');",
        "v_w := gen_random_uuid();",
        `INSERT INTO public.mgm_workers (id, job, scope_type, org_id, label) VALUES (v_w, '${orgJob("live")}', 'org', v_org, 'Org lease');`,
        `SELECT l.* INTO v_row FROM public.fn_worker_lease('${orgJob("live")}', 30, v_org) l;`,
        "v_res := v_res || jsonb_build_object('own', jsonb_build_object('status', v_row.status, 'worker', v_row.worker_id = v_w));",
        step("other_org", `PERFORM public.fn_worker_lease('${orgJob("live")}', 30, v_org2)`),
        "v_w := gen_random_uuid();",
        `INSERT INTO public.mgm_workers (id, job, scope_type, org_id, label, ended_at) VALUES (v_w, '${orgJob("ended")}', 'org', v_org, 'Ended', now());`,
        `SELECT l.* INTO v_row FROM public.fn_worker_lease('${orgJob("ended")}', 30, v_org) l;`,
        "v_res := v_res || jsonb_build_object('ended', jsonb_build_object('status', v_row.status, 'expires', v_row.expires_at));",
        runsOf("ended_runs"),
      ].join("\n"),
      "v_w uuid; v_org uuid; v_org2 uuid; v_row record;",
    );
    expect(r.own).toEqual({ status: "leased", worker: true });
    expect(r.other_org).toMatchObject({ ok: false, sqlstate: "P0002", detail: "worker_not_found" });
    expect(r.ended).toEqual({ status: "ended", expires: null });
    expect(r.ended_runs).toEqual([{ outcome: "skipped", error_code: null, counts: null, open: false, leased: false }]);
  });

  it("refuses bad arguments, a job that is not an application job, a scope that does not fit the job, and a job with no worker", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        `v_w := gen_random_uuid(); INSERT INTO public.mgm_workers (id, job, scope_type, label) VALUES (v_w, '${dbJob("db")}', 'installation', 'Database duty');`,
        step("no_job", "PERFORM public.fn_worker_lease(NULL, 30)"),
        step("no_bound", `PERFORM public.fn_worker_lease('${dutyJob("args")}', NULL)`),
        step("zero_bound", `PERFORM public.fn_worker_lease('${dutyJob("args")}', 0)`),
        step("long_bound", `PERFORM public.fn_worker_lease('${dutyJob("args")}', 901)`),
        step("unknown_job", "PERFORM public.fn_worker_lease('no-such-job', 30)"),
        step("database_job", `PERFORM public.fn_worker_lease('${dbJob("db")}', 30)`),
        step("duty_with_org", `PERFORM public.fn_worker_lease('${dutyJob("args")}', 30, gen_random_uuid())`),
        step("org_job_without_org", `PERFORM public.fn_worker_lease('${orgJob("args")}', 30)`),
        step("no_worker", `PERFORM public.fn_worker_lease('${dutyJob("args")}', 30)`),
        step("bound_900", `PERFORM public.fn_worker_lease('${dutyJob("args")}', 900)`),
        "v_res := v_res || jsonb_build_object('runs', to_jsonb((SELECT count(*) FROM public.mgm_worker_runs WHERE worker_id = v_w)));",
      ].join("\n"),
      "v_w uuid;",
    );
    const args = { ok: false, sqlstate: "22023", detail: "worker_lease_arguments" };
    expect(r.no_job).toMatchObject(args);
    expect(r.no_bound).toMatchObject(args);
    expect(r.zero_bound).toMatchObject(args);
    expect(r.long_bound).toMatchObject(args);
    expect(r.unknown_job).toMatchObject({ ok: false, sqlstate: "22023", detail: "worker_job_not_leasable" });
    expect(r.database_job).toMatchObject({ ok: false, sqlstate: "22023", detail: "worker_job_not_leasable" });
    expect(r.duty_with_org).toMatchObject(args);
    expect(r.org_job_without_org).toMatchObject(args);
    expect(r.no_worker).toMatchObject({ ok: false, sqlstate: "P0002", detail: "worker_not_found" });
    // 900 seconds is the last bound taken; it gets as far as the missing worker.
    expect(r.bound_900).toMatchObject({ ok: false, detail: "worker_not_found" });
    expect(r.runs as unknown).toBe(0);
  });

  // ── fn_worker_lease_settle ─────────────────────────────────────────────

  it("ends the run it names once, through fn_worker_run_settle, so the next lease is not busy", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        newDuty(dutyJob("settle")),
        `SELECT l.run_id INTO v_run FROM public.fn_worker_lease('${dutyJob("settle")}', 30) l;`,
        "v_got := public.fn_worker_lease_settle(v_run, 'failed', '{\"organizations\": 2}', 'pull_failed');",
        "v_res := v_res || jsonb_build_object('same_id', v_got = v_run);",
        failuresOf("after_failed"),
        step("again", "PERFORM public.fn_worker_lease_settle(v_run, 'succeeded')"),
        step("unknown_run", "PERFORM public.fn_worker_lease_settle(gen_random_uuid(), 'succeeded')"),
        step("no_run", "PERFORM public.fn_worker_lease_settle(NULL, 'succeeded')"),
        `SELECT l.run_id INTO v_run FROM public.fn_worker_lease('${dutyJob("settle")}', 30) l;`,
        "v_res := v_res || jsonb_build_object('next_leased', v_run IS NOT NULL);",
        step("bad_outcome", "PERFORM public.fn_worker_lease_settle(v_run, 'cancelled')"),
        step("failed_without_code", "PERFORM public.fn_worker_lease_settle(v_run, 'failed')"),
        "PERFORM public.fn_worker_lease_settle(v_run, 'succeeded', '{\"sent\": 3}');",
        failuresOf("after_succeeded"),
        runsOf("runs"),
      ].join("\n"),
      "v_w uuid; v_run uuid; v_got uuid;",
    );
    expect(r.same_id).toBe(true);
    expect(r.after_failed).toBe(1);
    expect(r.again).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_run_not_open" });
    expect(r.unknown_run).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_run_not_open" });
    expect(r.no_run).toMatchObject({ ok: false, sqlstate: "22023", detail: "worker_run_arguments" });
    expect(r.next_leased).toBe(true);
    expect(r.bad_outcome).toMatchObject({ ok: false, sqlstate: "22023", detail: "worker_run_arguments" });
    // The table's CHECK: only a failed run has an error code, and every failed run has one.
    expect(r.failed_without_code).toMatchObject({ ok: false, sqlstate: "23514" });
    expect(r.after_succeeded).toBe(0);
    expect(r.runs).toEqual([
      { outcome: "failed", error_code: "pull_failed", counts: { organizations: 2 }, open: false, leased: true },
      { outcome: "succeeded", error_code: null, counts: { sent: 3 }, open: false, leased: true },
    ]);
  });

  it("still takes the settle of a lease that has expired while no other lease has settled it", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        newDuty(dutyJob("late")),
        "v_run := gen_random_uuid();",
        "INSERT INTO public.mgm_worker_runs (id, worker_id, started_at, lease_expires_at) VALUES (v_run, v_w, now() - interval '10 minutes', now() - interval '1 minute');",
        step("late", "PERFORM public.fn_worker_lease_settle(v_run, 'succeeded')"),
        runsOf("runs"),
      ].join("\n"),
      "v_w uuid; v_run uuid;",
    );
    expect(r.late).toEqual({ ok: true });
    expect(r.runs).toEqual([{ outcome: "succeeded", error_code: null, counts: null, open: false, leased: true }]);
  });

  // ── fn_worker_lease_live ───────────────────────────────────────────────

  it("answers the named run while it is the named worker's live lease, and refuses anything else", () => {
    const live = (worker: string, job: string, run: string) => `public.fn_worker_lease_live(${worker}, '${job}', ${run})`;
    const r = ownerReport<Record<string, StepResult | boolean>>(
      [
        newDuty(dutyJob("live")),
        step("before_lease", `PERFORM ${live("v_w", dutyJob("live"), "gen_random_uuid()")}`),
        `SELECT l.run_id INTO v_run FROM public.fn_worker_lease('${dutyJob("live")}', 30) l;`,
        `v_res := v_res || jsonb_build_object('live', ${live("v_w", dutyJob("live"), "v_run")} = v_run);`,
        step("other_job", `PERFORM ${live("v_w", dutyJob("other"), "v_run")}`),
        step("other_worker", `PERFORM ${live("gen_random_uuid()", dutyJob("live"), "v_run")}`),
        step("other_run", `PERFORM ${live("v_w", dutyJob("live"), "gen_random_uuid()")}`),
        step("no_run", `PERFORM ${live("v_w", dutyJob("live"), "NULL")}`),
        "PERFORM public.fn_worker_lease_settle(v_run, 'succeeded');",
        step("after_settle", `PERFORM ${live("v_w", dutyJob("live"), "v_run")}`),
        "INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at) VALUES (v_w, now() - interval '10 minutes', now() - interval '1 minute') RETURNING id INTO v_run;",
        step("expired", `PERFORM ${live("v_w", dutyJob("live"), "v_run")}`),
      ].join("\n"),
      "v_w uuid; v_run uuid;",
    );
    const notLive = { ok: false, sqlstate: "55000", detail: "worker_lease_not_live" };
    expect(r.before_lease).toMatchObject(notLive);
    expect(r.live).toBe(true);
    expect(r.other_job).toMatchObject(notLive);
    expect(r.other_worker).toMatchObject(notLive);
    expect(r.other_run).toMatchObject(notLive);
    expect(r.no_run).toMatchObject(notLive);
    expect(r.after_settle).toMatchObject(notLive);
    expect(r.expired).toMatchObject(notLive);
  });

  it("refuses a run whose lease expired after the next lease opened a new run of the worker, and answers the new run", () => {
    const live = (run: string) => `public.fn_worker_lease_live(v_w, '${dutyJob("late-live")}', ${run})`;
    const r = ownerReport<Record<string, StepResult | boolean>>(
      [
        newDuty(dutyJob("late-live")),
        // R1, leased by a route that then runs past its lease.
        "v_r1 := gen_random_uuid();",
        "INSERT INTO public.mgm_worker_runs (id, worker_id, started_at, lease_expires_at) VALUES (v_r1, v_w, now() - interval '10 minutes', now() - interval '1 minute');",
        // The next tick settles R1 as expired and leases R2.
        `SELECT l.run_id INTO v_r2 FROM public.fn_worker_lease('${dutyJob("late-live")}', 30) l;`,
        step("r1", `PERFORM ${live("v_r1")}`),
        `v_res := v_res || jsonb_build_object('r2', ${live("v_r2")} = v_r2, 'distinct', v_r1 <> v_r2);`,
        step("r1_settle", "PERFORM public.fn_worker_lease_settle(v_r1, 'succeeded')"),
      ].join("\n"),
      "v_w uuid; v_r1 uuid; v_r2 uuid;",
    );
    expect(r.r1).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_lease_not_live" });
    expect(r.r2).toBe(true);
    expect(r.distinct).toBe(true);
    expect(r.r1_settle).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_run_not_open" });
  });

  // ── The clock (header item 6) ──────────────────────────────────────────
  // Each case waits inside one transaction until a lease has ended, so now(),
  // the transaction's start, is still before the lease's end while the clock
  // is past it: judged by now(), each would pass a lease that has ended.

  it("refuses a write whose transaction began while the lease was live but which runs after it ended", () => {
    const live = `public.fn_worker_lease_live(v_w, '${dutyJob("clock-live")}', v_run)`;
    const r = ownerReport<Record<string, StepResult | boolean>>(
      [
        newDuty(dutyJob("clock-live")),
        "v_run := gen_random_uuid();",
        "INSERT INTO public.mgm_worker_runs (id, worker_id, started_at, lease_expires_at) VALUES (v_run, v_w, now(), clock_timestamp() + interval '0.5 seconds');",
        step("before_end", `PERFORM ${live}`),
        "PERFORM pg_sleep(1);",
        "v_res := v_res || jsonb_build_object('now_before_end', (SELECT lease_expires_at > now() FROM public.mgm_worker_runs WHERE id = v_run));",
        step("after_end", `PERFORM ${live}`),
      ].join("\n"),
      "v_w uuid; v_run uuid;",
    );
    expect(r.before_end).toEqual({ ok: true });
    expect(r.now_before_end).toBe(true);
    expect(r.after_end).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_lease_not_live" });
  });

  it("settles a lease that ended while its transaction waited, instead of answering busy, and stamps the new run from the clock", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        newDuty(dutyJob("clock-lease")),
        "INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at) VALUES (v_w, now(), clock_timestamp() + interval '0.5 seconds');",
        "PERFORM pg_sleep(1);",
        `SELECT l.* INTO v_row FROM public.fn_worker_lease('${dutyJob("clock-lease")}', 30) l;`,
        "v_res := v_res || jsonb_build_object('status', v_row.status);",
        runsOf("runs"),
        "v_res := v_res || jsonb_build_object('new_run', (SELECT jsonb_build_object('started_after_wait', r.started_at >= now() + interval '1 second', 'lease_seconds', EXTRACT(EPOCH FROM r.lease_expires_at - r.started_at)) FROM public.mgm_worker_runs r WHERE r.id = v_row.run_id));",
      ].join("\n"),
      "v_w uuid; v_row record;",
    );
    expect(r.status).toBe("leased");
    expect(r.runs).toEqual([
      { outcome: "failed", error_code: "lease_expired", counts: null, open: false, leased: true },
      { outcome: null, error_code: null, counts: null, open: true, leased: true },
    ]);
    expect(r.new_run).toEqual({ started_after_wait: true, lease_seconds: 90 });
  });

  // ── Definitions and privileges ─────────────────────────────────────────

  it("all three are SECURITY DEFINER, owned by postgres and pinned; the lease and its settle are executable by service_role alone, the live check by no role", () => {
    const rows = ownerRows<{
      fn: string;
      definer: boolean;
      owner: string;
      config: string;
      args: string;
      authenticated: boolean;
      anon: boolean;
      service_role: boolean;
      mgm_agent: boolean;
      public_role: boolean;
    }>(
      `SELECT p.proname AS fn, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner,
              p.proconfig::text AS config, pg_get_function_identity_arguments(p.oid) AS args,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              has_function_privilege('mgm_agent', p.oid, 'EXECUTE') AS mgm_agent,
              EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_role
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('fn_worker_lease', 'fn_worker_lease_settle', 'fn_worker_lease_live')
        ORDER BY 1`,
    );
    const pinned = { definer: true, owner: "postgres", config: '{"search_path=public, pg_temp"}', authenticated: false, anon: false, mgm_agent: false, public_role: false };
    expect(rows).toEqual([
      { fn: "fn_worker_lease", args: "_job text, _time_bound_seconds integer, _org_id uuid", service_role: true, ...pinned },
      { fn: "fn_worker_lease_live", args: "_worker_id uuid, _job text, _run_id uuid", service_role: false, ...pinned },
      { fn: "fn_worker_lease_settle", args: "_run_id uuid, _outcome text, _counts jsonb, _error_code text", service_role: true, ...pinned },
    ]);
  });

  it("the lease locks the worker row before it reads or settles any run row", () => {
    const [{ def }] = ownerRows<{ def: string }>(
      `SELECT pg_get_functiondef('public.fn_worker_lease(text, integer, uuid)'::regprocedure) AS def`,
    );
    // The statements only: the DECLARE section names mgm_worker_runs as a row type.
    const code = def.replace(/--[^\n]*/g, "");
    const body = code.slice(code.search(/\bBEGIN\b/));
    const workerLock = body.search(/FROM public\.mgm_workers w\s+WHERE[^;]*FOR UPDATE;/);
    const firstRun = body.search(/mgm_worker_runs|fn_worker_run_settle/);
    expect(workerLock).toBeGreaterThan(-1);
    expect(firstRun).toBeGreaterThan(workerLock);
  });

  it("through the database API: anon, a signed-in person and an agent token are refused all three, the service role the live check; the service role reaches the lease and its settle", async () => {
    const someone = crypto.randomUUID();
    const callers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["authenticated", clientAs(await mintUserJwt(someone))],
      ["agent", clientAs(await mintAgentJwt(someone))],
    ];
    for (const [who, client] of callers) {
      const l = await client.rpc("fn_worker_lease", { _job: "no-such-job", _time_bound_seconds: 30 });
      expectApiRoleRefused(l.error, `${who} fn_worker_lease`);
      const s = await client.rpc("fn_worker_lease_settle", { _run_id: crypto.randomUUID(), _outcome: "succeeded" });
      expectApiRoleRefused(s.error, `${who} fn_worker_lease_settle`);
      const live = await client.rpc("fn_worker_lease_live", { _worker_id: crypto.randomUUID(), _job: "no-such-job", _run_id: crypto.randomUUID() });
      expectApiRoleRefused(live.error, `${who} fn_worker_lease_live`);
    }

    const svc = await serviceClient();
    // Answered by the functions themselves: no such job, and no such run.
    const l = await svc.rpc("fn_worker_lease", { _job: "no-such-job", _time_bound_seconds: 30 });
    expect(l.error?.details, l.error?.message).toBe("worker_job_not_leasable");
    const s = await svc.rpc("fn_worker_lease_settle", { _run_id: crypto.randomUUID(), _outcome: "succeeded" });
    expect(s.error?.details, s.error?.message).toBe("worker_run_not_open");
    const live = await svc.rpc("fn_worker_lease_live", { _worker_id: crypto.randomUUID(), _job: "no-such-job", _run_id: crypto.randomUUID() });
    expectApiRoleRefused(live.error, "service_role fn_worker_lease_live");
  });

  it("left nothing behind: fn_worker_job_spec answers no test job and no test worker exists", () => {
    expect(
      ownerRows<{ spec: boolean; workers: number }>(
        `SELECT public.fn_worker_job_spec('${dutyJob("one")}') IS NULL AS spec,
                (SELECT count(*)::int FROM public.mgm_workers WHERE job LIKE 'test-lease-%') AS workers`,
      ),
    ).toEqual([{ spec: true, workers: 0 }]);
  });
});
