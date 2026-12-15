/**
 * worker_pause_and_view.test.ts (migration 20261209100000)
 *
 * The workers view's read and pausing and resuming a worker (#462, ACM E6;
 * RFC #398 § 4.1, § 4.8, § 4.12), against a live local Supabase:
 *   - definitions and privileges: fn_worker_status, fn_worker_pause and
 *     fn_worker_resume SECURITY DEFINER, owned by postgres, search_path
 *     pinned, executable by authenticated alone; the pause and resume lock
 *     the worker row and name no run;
 *   - through the database API: anon, the service role and an agent token
 *     refused all three; who reads which workers through fn_worker_status;
 *     a pause refused before any row is read to anyone but a super admin;
 *   - as a signed-in person, inside an owner block: what fn_worker_status
 *     answers (the job's failure limit, the newest finished run, the
 *     oldest eligible row's age, now()); a pause and a resume with their
 *     events and actors in order of time, a second identical send changing
 *     nothing, a lapsed pause recorded with no actor before the pause that
 *     clears it, the bounds on hours and the refusals.
 *
 * A worker row can be written, or rewritten, only while fn_worker_job_spec
 * answers for its job, and it answers only for WORKER_JOBS' (notifying-deliver,
 * monitoring-evaluate and erpnext-sync, whose workers this suite leaves
 * alone) (the job
 * CHECKs are judged on every write of a row, 20261208120000 item 3). As in
 * worker_tables.test.ts, the suite re-issues fn_worker_job_spec as the owner
 * for this run's test jobs:
 *   - beforeAll commits a duty and two organization workers, with a run
 *     each, in one owner block that puts the migration's definition back
 *     before it commits, for the cases read through the database API, which
 *     never rewrite those rows;
 *   - every case that writes a worker runs in an owner block that re-issues
 *     the function, sets the signed-in person's claims and switches to
 *     `authenticated` for each call, and ends by raising its report, so
 *     nothing it did is kept.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  clientAs,
  mintAgentJwt,
  LOCAL_SUPABASE_URL,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[worker_pause_and_view] SKIP_RLS_TESTS=1 — skipping suite.");
}

const F = {
  orgA: "e6e60000-0000-4000-8000-00000000000a",
  orgB: "e6e60000-0000-4000-8000-00000000000b",
  communityA: "e6e60000-0000-4000-8001-00000000000a",
  mgA: "e6e60000-0000-4000-8002-00000000000a",
  tenantA: "e6e60000-0000-4000-8005-00000000000a",
  workerA: "e6e60000-0000-4000-9000-00000000000a",
  workerB: "e6e60000-0000-4000-9000-00000000000b",
  duty: "e6e60000-0000-4000-9000-00000000000d",
};

const STAMP = Date.now();
const EMAIL = {
  managerA: `wpause-mgr-a-${STAMP}@test.local`,
  superAdmin: `wpause-sa-${STAMP}@test.local`,
  tenant: `wpause-tenant-${STAMP}@test.local`,
  noRole: `wpause-norole-${STAMP}@test.local`,
};

const orgJob = (suffix: string) => `test-wpause-org-${STAMP}-${suffix}`;
const dutyJob = (suffix: string) => `test-wpause-duty-${STAMP}-${suffix}`;

/** fn_worker_job_spec answering for this run's test jobs (see the file's comment). */
const TEST_SPEC = `
CREATE OR REPLACE FUNCTION public.fn_worker_job_spec(
  _job TEXT, OUT plugin TEXT, OUT scope TEXT, OUT kind TEXT, OUT failure_limit INTEGER, OUT while_off TEXT)
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $spec$
BEGIN
  IF _job LIKE 'test-wpause-org-${STAMP}-%' THEN
    plugin := 'operations'; scope := 'org'; kind := 'application'; failure_limit := 3; while_off := 'skip';
  ELSIF _job LIKE 'test-wpause-duty-${STAMP}-%' THEN
    plugin := 'operations'; scope := 'installation'; kind := 'database'; failure_limit := 12; while_off := 'run';
  END IF;
END;
$spec$`;

const WITH_TEST_SPEC = `EXECUTE $ddl$${TEST_SPEC}$ddl$;`;

let managerA: TestUser;
let superAdmin: TestUser;
let tenantUser: TestUser;
let noRole: TestUser;

// ── Helpers ─────────────────────────────────────────────────────────────

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[worker_pause_and_view] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

function ownerRun(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[worker_pause_and_view] owner statement failed: ${result.output}`);
}

/**
 * Runs PL/pgSQL as the owner with the test jobs known, in a block that always
 * ends by raising its report (so nothing it did is kept), and returns the
 * report. `body` adds to `v_res` through `step`, `as` and `record`.
 */
function ownerReport<T>(body: string, declare = ""): T {
  const result = runAsDatabaseOwner(
    [
      "DO $report$",
      `DECLARE v_res jsonb := '{}'; v_out jsonb; v_state text; v_detail text; v_msg text; ${declare}`,
      "BEGIN",
      WITH_TEST_SPEC,
      body,
      "  RAISE EXCEPTION 'REPORT|%', v_res;",
      "END",
      "$report$",
    ].join("\n"),
  );
  const match = /REPORT\|(.*)/.exec(result.output);
  if (!match) throw new Error(`[worker_pause_and_view] owner report failed: ${result.output}`);
  return JSON.parse(match[1]) as T;
}

interface StepResult {
  ok: boolean;
  out?: unknown;
  sqlstate?: string;
  detail?: string | null;
  message?: string;
}

/**
 * PL/pgSQL that runs `query` (a SELECT returning one jsonb, or nothing) as
 * the signed-in person `userId` (null: no session) in a sub-transaction,
 * under the role `authenticated`, and records its answer or its error in
 * `v_res` under `name`. The role and the claims end with the sub-transaction.
 */
function as(name: string, userId: string | null, query: string): string {
  const claims = userId === null ? "'{}'" : `'${JSON.stringify({ sub: userId, role: "authenticated" })}'`;
  return [
    "  BEGIN",
    `    PERFORM set_config('request.jwt.claims', ${claims}, true);`,
    "    SET LOCAL ROLE authenticated;",
    `    v_out := (${query});`,
    "    RESET ROLE;",
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', true, 'out', v_out));`,
    "  EXCEPTION WHEN OTHERS THEN",
    "    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_detail = PG_EXCEPTION_DETAIL, v_msg = MESSAGE_TEXT;",
    "    RESET ROLE;",
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', false, 'sqlstate', v_state, 'detail', v_detail, 'message', v_msg));`,
    "  END;",
  ].join("\n");
}

/** PL/pgSQL that records the value of `query` (one jsonb), read as the owner, in `v_res` under `name`. */
const record = (name: string, query: string) => `  v_res := v_res || jsonb_build_object('${name}', (${query}));`;

const pause = (job: string, hours: number | "NULL", org: string | null = null) =>
  `SELECT to_jsonb(p) FROM public.fn_worker_pause('${job}', ${hours}, ${org ? `'${org}'` : "NULL"}) p`;
const resume = (job: string, org: string | null = null) =>
  `SELECT jsonb_build_object('outcome', p.outcome) FROM public.fn_worker_resume('${job}', ${org ? `'${org}'` : "NULL"}) p`;
const status = `SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) FROM public.fn_worker_status() s`;

/** The worker's pause, failure count and events, as the owner sees them, the events in order of their time alone. */
const workerState = (id: string) => `SELECT jsonb_build_object(
    'paused_at', w.paused_at, 'paused_by', w.paused_by, 'paused_until', w.paused_until,
    'events', (SELECT COALESCE(jsonb_agg(jsonb_build_object('action', e.action, 'actor', e.actor_user_id,
                 'paused_until', e.paused_until, 'at', e.at) ORDER BY e.at), '[]'::jsonb)
                 FROM public.mgm_worker_events e WHERE e.worker_id = w.id))
  FROM public.mgm_workers w WHERE w.id = '${id}'`;

/** PL/pgSQL that writes a duty and the two organization workers under this case's own jobs. */
function newWorkers(suffix: string, extra = ""): string {
  return `
  INSERT INTO public.mgm_workers (id, job, scope_type, org_id, label) VALUES
    ('${F.duty}', '${dutyJob(suffix)}', 'installation', NULL, 'Case duty'),
    ('${F.workerA}', '${orgJob(suffix)}', 'org', '${F.orgA}', 'Case worker of A'),
    ('${F.workerB}', '${orgJob(suffix)}', 'org', '${F.orgB}', 'Case worker of B');
  ${extra}`;
}

/** The case's workers replace the committed fixtures inside the block, under the same ids. */
const CLEAR_FIXTURES = `DELETE FROM public.mgm_workers WHERE id IN ('${F.duty}', '${F.workerA}', '${F.workerB}');`;

function expectApiRoleRefused(error: { code?: string; message?: string } | null, what: string): void {
  expect(error, what).not.toBeNull();
  expect(
    error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
    `${what}: ${error?.code} ${error?.message}`,
  ).toBe(true);
}

function anonClient(): SupabaseClient {
  return createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function insertOrThrow(client: SupabaseClient, table: string, rows: Record<string, unknown> | Record<string, unknown>[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[worker_pause_and_view] fixture insert failed on ${table}: ${error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  // Deleting judges no CHECK; events and runs go by cascade.
  ownerRun(`DELETE FROM public.mgm_workers WHERE job LIKE 'test-wpause-%'`);
  await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: Object.values(EMAIL) });
}

const FUNCTIONS = ["fn_worker_pause", "fn_worker_resume", "fn_worker_status"] as const;

desc("20261209100000_worker_pause_and_view.sql", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: F.orgA, name: "Pause Org A" },
      { id: F.orgB, name: "Pause Org B" },
    ]);
    await insertOrThrow(svc, "communities", { id: F.communityA, org_id: F.orgA, name: "Pause Comm A" });
    await insertOrThrow(svc, "microgrids", {
      id: F.mgA,
      community_id: F.communityA,
      name: "Pause MG A",
      currency: "UGX",
      timezone: "Africa/Kampala",
    });
    await insertOrThrow(svc, "tenants", {
      id: F.tenantA,
      microgrid_id: F.mgA,
      display_name: "Pause Tenant",
      primary_phone: "+256700000462",
    });

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: F.tenantA });
    noRole = await createTestUser({ email: EMAIL.noRole, role: null });

    // A duty and one worker of each organization, each with a run, committed
    // with the migration's fn_worker_job_spec put back.
    ownerRun(
      [
        "DO $fixture$",
        "DECLARE v_orig text := pg_get_functiondef('public.fn_worker_job_spec(text)'::regprocedure);",
        "BEGIN",
        WITH_TEST_SPEC,
        newWorkers("read"),
        `  INSERT INTO public.mgm_worker_runs (worker_id, started_at, ended_at, outcome, counts)
             SELECT id, now() - interval '1 minute', now(), 'succeeded', '{"oldest_eligible_seconds": 60}'::jsonb
               FROM public.mgm_workers WHERE id IN ('${F.workerA}', '${F.workerB}', '${F.duty}');`,
        "  EXECUTE v_orig;",
        "END",
        "$fixture$",
      ].join("\n"),
    );
  }, 180_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── Definitions and privileges ─────────────────────────────────────────

  it("the fixture put fn_worker_job_spec back, answering NULL for every name", () => {
    expect(
      ownerRows<{ none: boolean }>(`SELECT public.fn_worker_job_spec('${dutyJob("read")}') IS NULL AS none`),
    ).toEqual([{ none: true }]);
  });

  it("the three functions are SECURITY DEFINER, owned by postgres, pinned, and executable by authenticated alone", () => {
    const rows = ownerRows<Record<string, unknown>>(
      `SELECT p.proname AS fn, p.prosecdef AS definer, p.provolatile::text AS volatility,
              pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS config,
              pg_get_function_identity_arguments(p.oid) AS args,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              has_function_privilege('mgm_agent', p.oid, 'EXECUTE') AS mgm_agent,
              p.proacl::text AS acl
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (${FUNCTIONS.map((f) => `'${f}'`).join(", ")})
        ORDER BY 1`,
    );
    const open = {
      definer: true,
      owner: "postgres",
      config: '{"search_path=public, pg_temp"}',
      authenticated: true,
      anon: false,
      service_role: false,
      mgm_agent: false,
      acl: "{postgres=X/postgres,authenticated=X/postgres}",
    };
    expect(rows).toEqual([
      { fn: "fn_worker_pause", volatility: "v", args: "_job text, _hours integer, _org_id uuid", ...open },
      { fn: "fn_worker_resume", volatility: "v", args: "_job text, _org_id uuid", ...open },
      { fn: "fn_worker_status", volatility: "s", args: "", ...open },
    ]);
  });

  it("the pause and resume lock the worker row and name no run, so they keep the lock order of 20261208120000 item 10", () => {
    const rows = ownerRows<{ fn: string; src: string }>(
      `SELECT proname AS fn, prosrc AS src FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace AND proname IN ('fn_worker_pause', 'fn_worker_resume') ORDER BY 1`,
    );
    expect(rows.map((r) => r.fn)).toEqual(["fn_worker_pause", "fn_worker_resume"]);
    for (const { fn, src } of rows) {
      expect(src, fn).toMatch(/FROM public\.mgm_workers w\s+WHERE w\.job = _job AND w\.org_id IS NOT DISTINCT FROM _org_id\s+FOR UPDATE;/);
      expect(src, fn).not.toMatch(/mgm_worker_runs/);
    }
  });

  // ── Through the database API ───────────────────────────────────────────

  it("anon, the service role and an agent token, even a super admin's, are refused all three", async () => {
    const callers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["service_role", await serviceClient()],
      ["agent", clientAs(await mintAgentJwt(superAdmin.userId))],
    ];
    for (const [who, client] of callers) {
      expectApiRoleRefused((await client.rpc("fn_worker_status")).error, `${who} fn_worker_status`);
      expectApiRoleRefused((await client.rpc("fn_worker_pause", { _job: dutyJob("read"), _hours: 1 })).error, `${who} fn_worker_pause`);
      expectApiRoleRefused((await client.rpc("fn_worker_resume", { _job: dutyJob("read") })).error, `${who} fn_worker_resume`);
    }
  });

  it("fn_worker_status gives a super admin every worker, an org manager their organization's, and a tenant or a person with no role none", async () => {
    const ids = async (client: SupabaseClient) => {
      const { data, error } = await client.rpc("fn_worker_status");
      expect(error).toBeNull();
      return (data ?? [])
        .map((r: { worker_id: string }) => r.worker_id)
        .filter((id: string) => [F.duty, F.workerA, F.workerB].includes(id))
        .sort();
    };
    expect(await ids(superAdmin.client)).toEqual([F.duty, F.workerA, F.workerB].sort());
    expect(await ids(managerA.client)).toEqual([F.workerA]);
    expect(await ids(tenantUser.client)).toEqual([]);
    expect(await ids(noRole.client)).toEqual([]);
  });

  it("an org manager, a tenant and a person with no role are refused a duty's pause and resume before any row is read", async () => {
    for (const [who, client] of [
      ["org manager", managerA.client],
      ["tenant", tenantUser.client],
      ["no role", noRole.client],
    ] as const) {
      const p = await client.rpc("fn_worker_pause", { _job: dutyJob("read"), _hours: 1 });
      expect(p.error?.code, `${who} pause`).toBe("42501");
      const r = await client.rpc("fn_worker_resume", { _job: dutyJob("read") });
      expect(r.error?.code, `${who} resume`).toBe("42501");
    }
    expect(ownerRows<{ paused: boolean }>(`SELECT paused_at IS NOT NULL AS paused FROM public.mgm_workers WHERE id = '${F.duty}'`)).toEqual([
      { paused: false },
    ]);
  });

  // ── As a signed-in person, in an owner block ───────────────────────────

  it("fn_worker_status answers the job's failure limit, the newest finished run, the oldest eligible row's age and now()", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        CLEAR_FIXTURES,
        newWorkers(
          "status",
          `UPDATE public.mgm_workers SET failures_in_a_row = 2 WHERE id = '${F.duty}';
           INSERT INTO public.mgm_worker_runs (worker_id, started_at, ended_at, outcome, counts, error_code) VALUES
             ('${F.duty}', now() - interval '30 minutes', now() - interval '29 minutes', 'succeeded', '{"oldest_eligible_seconds": 4000.5}', NULL),
             ('${F.duty}', now() - interval '20 minutes', now() - interval '19 minutes', 'succeeded', '{"ended": 3}', NULL),
             ('${F.duty}', now() - interval '10 minutes', now() - interval '9 minutes', 'failed', NULL, 'statement_timeout');
           INSERT INTO public.mgm_worker_runs (worker_id, started_at, outcome, lease_expires_at) VALUES
             ('${F.duty}', now() - interval '1 minute', NULL, now() + interval '5 minutes');`,
        ),
        as("sa", superAdmin.userId, status),
        as("manager", managerA.userId, status),
        as("tenant", tenantUser.userId, status),
        as("nobody", null, status),
        record("now", "SELECT to_jsonb(now())"),
      ].join("\n"),
    );
    const now = r.now as unknown as string;
    const rows = (r.sa.out as Record<string, unknown>[]).filter((row) => [F.duty, F.workerA, F.workerB].includes(row.worker_id as string));
    // Duties first, then organization workers by job and organization.
    expect(rows.map((row) => row.worker_id)).toEqual([F.duty, F.workerA, F.workerB]);
    const duty = rows[0];
    expect(duty).toMatchObject({
      job: dutyJob("status"),
      scope_type: "installation",
      org_id: null,
      label: "Case duty",
      paused_at: null,
      paused_until: null,
      ended_at: null,
      failures_in_a_row: 2,
      failure_limit: 12,
      last_run_outcome: "failed",
      last_run_error_code: "statement_timeout",
      // The newest succeeded run reports no age, so none is answered: an
      // older run's age is not today's.
      oldest_eligible_seconds: null,
      oldest_eligible_at: null,
    });
    expect(new Date(duty.checked_at as string).getTime()).toBe(new Date(now).getTime());
    expect(new Date(duty.last_run_started_at as string).getTime()).toBe(new Date(now).getTime() - 10 * 60_000);
    expect(rows[1]).toMatchObject({ job: orgJob("status"), scope_type: "org", org_id: F.orgA, failure_limit: 3, last_run_outcome: null });
    expect((r.manager.out as { worker_id: string }[]).map((row) => row.worker_id).filter((id) => [F.duty, F.workerA, F.workerB].includes(id))).toEqual([F.workerA]);
    expect(r.tenant).toEqual({ ok: true, out: [] });
    expect(r.nobody).toMatchObject({ ok: false, sqlstate: "42501" });
  });

  it("fn_worker_status reads the age from the newest succeeded run, and only as a number", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        CLEAR_FIXTURES,
        newWorkers(
          "lag",
          `INSERT INTO public.mgm_worker_runs (worker_id, started_at, ended_at, outcome, counts) VALUES
             ('${F.duty}', now() - interval '20 minutes', now() - interval '19 minutes', 'succeeded', '{"oldest_eligible_seconds": "90000"}'),
             ('${F.duty}', now() - interval '10 minutes', now() - interval '9 minutes', 'succeeded', '{"oldest_eligible_seconds": 90000}'),
             ('${F.duty}', now() - interval '5 minutes', now() - interval '4 minutes', 'skipped', NULL),
             ('${F.workerA}', now() - interval '5 minutes', now() - interval '4 minutes', 'succeeded', '{"oldest_eligible_seconds": "90000"}');`,
        ),
        as("sa", superAdmin.userId, status),
        record("now", "SELECT to_jsonb(now())"),
      ].join("\n"),
    );
    const now = new Date(r.now as unknown as string).getTime();
    const rows = r.sa.out as Record<string, unknown>[];
    const duty = rows.find((row) => row.worker_id === F.duty)!;
    expect(duty.oldest_eligible_seconds).toBe(90000);
    expect(new Date(duty.oldest_eligible_at as string).getTime()).toBe(now - 9 * 60_000);
    expect(duty.last_run_outcome).toBe("skipped");
    // A string is not a number of seconds.
    expect(rows.find((row) => row.worker_id === F.workerA)!.oldest_eligible_seconds).toBeNull();
  });

  it("a super admin pauses a duty once: a second identical send changes nothing; resuming ends the pause once", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        CLEAR_FIXTURES,
        newWorkers("pause"),
        as("pause", superAdmin.userId, pause(dutyJob("pause"), 2)),
        record("after_pause", workerState(F.duty)),
        as("again", superAdmin.userId, pause(dutyJob("pause"), 5)),
        record("after_again", workerState(F.duty)),
        as("resume", superAdmin.userId, resume(dutyJob("pause"))),
        record("after_resume", workerState(F.duty)),
        as("resume_again", superAdmin.userId, resume(dutyJob("pause"))),
        record("after_resume_again", workerState(F.duty)),
        record("now", "SELECT to_jsonb(now())"),
      ].join("\n"),
    );
    const now = new Date(r.now as unknown as string).getTime();
    const until = new Date(now + 2 * 3_600_000).toISOString();
    expect(r.pause).toMatchObject({ ok: true, out: { outcome: "paused" } });
    expect(new Date((r.pause.out as { paused_until: string }).paused_until).toISOString()).toBe(until);
    const paused = r.after_pause as unknown as { paused_by: string; paused_until: string; events: { action: string; actor: string; paused_until: string }[] };
    expect(paused.paused_by).toBe(superAdmin.userId);
    expect(new Date(paused.paused_until).toISOString()).toBe(until);
    expect(paused.events.map((e) => [e.action, e.actor, e.paused_until && new Date(e.paused_until).toISOString()])).toEqual([
      ["paused", superAdmin.userId, until],
    ]);
    // Already paused: the same end, and nothing written.
    expect(r.again).toMatchObject({ ok: true, out: { outcome: "already_paused" } });
    expect(new Date((r.again.out as { paused_until: string }).paused_until).toISOString()).toBe(until);
    expect(r.after_again).toEqual(r.after_pause);
    // Resumed by the caller, once.
    expect(r.resume).toEqual({ ok: true, out: { outcome: "resumed" } });
    const resumed = r.after_resume as unknown as { paused_at: null; paused_by: null; paused_until: null; events: { action: string; actor: string }[] };
    expect([resumed.paused_at, resumed.paused_by, resumed.paused_until]).toEqual([null, null, null]);
    expect(resumed.events.map((e) => [e.action, e.actor])).toEqual([
      ["paused", superAdmin.userId],
      ["resumed", superAdmin.userId],
    ]);
    expect(r.resume_again).toEqual({ ok: true, out: { outcome: "not_paused" } });
    expect(r.after_resume_again).toEqual(r.after_resume);
  });

  it("a lapsed pause is recorded as resumed with no actor, when it is cleared, by a pause or a resume, and before the pause that clears it", () => {
    const lapse = `UPDATE public.mgm_workers SET paused_at = now() - interval '3 hours', paused_by = '${superAdmin.userId}',
                     paused_until = now() - interval '1 hour' WHERE id = '${F.duty}';`;
    const r = ownerReport<Record<string, StepResult>>(
      [
        CLEAR_FIXTURES,
        newWorkers("lapse", lapse),
        as("pause", superAdmin.userId, pause(dutyJob("lapse"), 1)),
        record("after_pause", workerState(F.duty)),
        // Compared in the database, to the microsecond: the stamps differ by
        // less than the millisecond a JavaScript Date keeps.
        record(
          "paused_after_cleared",
          `SELECT to_jsonb(p.at > r.at) FROM public.mgm_worker_events p JOIN public.mgm_worker_events r
              ON r.worker_id = p.worker_id AND r.action = 'resumed'
            WHERE p.worker_id = '${F.duty}' AND p.action = 'paused'`,
        ),
        lapse,
        `DELETE FROM public.mgm_worker_events WHERE worker_id = '${F.duty}';`,
        as("resume", superAdmin.userId, resume(dutyJob("lapse"))),
        record("after_resume", workerState(F.duty)),
        record("now", "SELECT to_jsonb(now())"),
      ].join("\n"),
    );
    // now() is the transaction's start: the lapsed pause's event is stamped
    // with it, as fn_worker_run_settle stamps one, and the caller's 'paused'
    // event at the call (clock_timestamp()), after it, so the log read in
    // order of time alone ends paused, as the worker is (header item 6).
    const now = new Date(r.now as unknown as string).getTime();
    const clearedAt = new Date(now).toISOString();
    expect(r.pause).toMatchObject({ ok: true, out: { outcome: "paused" } });
    const paused = r.after_pause as unknown as { paused_at: string; events: { action: string; actor: string | null; at: string }[] };
    expect(new Date(paused.paused_at).getTime()).toBe(now);
    expect(paused.events.map((e) => [e.action, e.actor])).toEqual([
      ["resumed", null],
      ["paused", superAdmin.userId],
    ]);
    expect(new Date(paused.events[0].at).toISOString()).toBe(clearedAt);
    expect(r.paused_after_cleared).toBe(true);
    expect(r.resume).toEqual({ ok: true, out: { outcome: "not_paused" } });
    const resumed = r.after_resume as unknown as { paused_at: null; events: { action: string; actor: string | null; at: string }[] };
    expect(resumed.paused_at).toBeNull();
    expect(resumed.events.map((e) => [e.action, e.actor, new Date(e.at).toISOString()])).toEqual([["resumed", null, clearedAt]]);
  });

  it("a pause lasts 1 to 24 hours, and 24 keeps a duty within its bound", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        CLEAR_FIXTURES,
        newWorkers("hours"),
        as("zero", superAdmin.userId, pause(dutyJob("hours"), 0)),
        as("over", superAdmin.userId, pause(dutyJob("hours"), 25)),
        as("none", superAdmin.userId, pause(dutyJob("hours"), "NULL")),
        as("day", superAdmin.userId, pause(dutyJob("hours"), 24)),
        record(
          "bound",
          `SELECT to_jsonb(paused_until = paused_at + interval '24 hours') FROM public.mgm_workers WHERE id = '${F.duty}'`,
        ),
      ].join("\n"),
    );
    expect(r.zero).toMatchObject({ ok: false, sqlstate: "22023", detail: "worker_pause_hours" });
    expect(r.over).toMatchObject({ ok: false, sqlstate: "22023", detail: "worker_pause_hours" });
    expect(r.none).toMatchObject({ ok: false, sqlstate: "22004" });
    expect(r.day).toMatchObject({ ok: true, out: { outcome: "paused" } });
    expect(r.bound).toBe(true);
  });

  it("refuses alike an unknown job and a duty to anyone but a super admin, and tells a super admin the worker is not found", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        CLEAR_FIXTURES,
        newWorkers("who"),
        as("manager_duty", managerA.userId, pause(dutyJob("who"), 1)),
        as("manager_unknown", managerA.userId, pause(dutyJob("nothing"), 1)),
        as("tenant_duty", tenantUser.userId, pause(dutyJob("who"), 1)),
        as("norole_resume", noRole.userId, resume(dutyJob("who"))),
        as("nobody", null, pause(dutyJob("who"), 1)),
        as("sa_unknown", superAdmin.userId, pause(dutyJob("nothing"), 1)),
        as("sa_unknown_resume", superAdmin.userId, resume(dutyJob("nothing"))),
        as("sa_org_as_duty", superAdmin.userId, pause(orgJob("who"), 1)),
        as("no_job", superAdmin.userId, `SELECT jsonb_build_object('outcome', p.outcome) FROM public.fn_worker_resume(NULL) p`),
        record("events", `SELECT to_jsonb(count(*)) FROM public.mgm_worker_events WHERE worker_id IN ('${F.duty}', '${F.workerA}', '${F.workerB}')`),
      ].join("\n"),
    );
    for (const name of ["manager_duty", "manager_unknown", "tenant_duty", "norole_resume", "nobody"]) {
      expect(r[name], name).toMatchObject({ ok: false, sqlstate: "42501" });
      expect(r[name].detail ?? "", name).toBe("");
    }
    for (const name of ["sa_unknown", "sa_unknown_resume", "sa_org_as_duty"])
      expect(r[name], name).toMatchObject({ ok: false, sqlstate: "P0002", detail: "worker_not_found" });
    expect(r.no_job).toMatchObject({ ok: false, sqlstate: "22004" });
    expect(r.events).toBe(0);
  });

  it("an organization worker: its organization's staff and a super admin, while the job's plugin is on, and never once it ended", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        CLEAR_FIXTURES,
        newWorkers("org"),
        // The test jobs' plugin is operations, which is off until turned on.
        as("off", managerA.userId, pause(orgJob("org"), 1, F.orgA)),
        `INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled) VALUES
           ('${F.orgA}', 'operations', '0.1.0', true), ('${F.orgB}', 'operations', '0.1.0', true);`,
        as("manager", managerA.userId, pause(orgJob("org"), 1, F.orgA)),
        as("manager_resume", managerA.userId, resume(orgJob("org"), F.orgA)),
        as("other_org", managerA.userId, pause(orgJob("org"), 1, F.orgB)),
        as("tenant", tenantUser.userId, pause(orgJob("org"), 1, F.orgA)),
        as("sa", superAdmin.userId, pause(orgJob("org"), 1, F.orgB)),
        record("b", workerState(F.workerB)),
        `UPDATE public.mgm_workers SET ended_at = now(), paused_at = NULL, paused_by = NULL, paused_until = NULL WHERE id = '${F.workerA}';`,
        as("ended", managerA.userId, pause(orgJob("org"), 1, F.orgA)),
        as("ended_resume", managerA.userId, resume(orgJob("org"), F.orgA)),
      ].join("\n"),
    );
    expect(r.off).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_plugin_disabled" });
    expect(r.manager).toMatchObject({ ok: true, out: { outcome: "paused" } });
    expect(r.manager_resume).toEqual({ ok: true, out: { outcome: "resumed" } });
    expect(r.other_org).toMatchObject({ ok: false, sqlstate: "42501" });
    expect(r.tenant).toMatchObject({ ok: false, sqlstate: "42501" });
    expect(r.sa).toMatchObject({ ok: true, out: { outcome: "paused" } });
    expect((r.b as unknown as { events: { action: string; actor: string }[] }).events.map((e) => [e.action, e.actor])).toEqual([
      ["paused", superAdmin.userId],
    ]);
    expect(r.ended).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_ended" });
    expect(r.ended_resume).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_ended" });
  });
});
