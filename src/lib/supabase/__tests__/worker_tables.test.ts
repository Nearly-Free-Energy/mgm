/**
 * worker_tables.test.ts (migration 20261208120000)
 *
 * The worker tables and run bookkeeping (#459, ACM E3; RFC #398 § 2, § 4.8,
 * § 5), against a live local Supabase:
 *   - definitions and privileges: the three tables' columns, row security,
 *     their one FOR SELECT policy each, SELECT the only privilege of
 *     authenticated and service_role, nothing for anon or mgm_agent, no
 *     realtime; fn_worker_job_spec and fn_worker_run_settle executable by no
 *     API role;
 *   - direct writes refused to anon, authenticated and service_role, and
 *     both functions refused to them through the database API;
 *   - who reads what: an org manager their organization's workers, events
 *     and runs only; a super admin the installation's too; a tenant-only
 *     person, a person with no role and an agent token nothing;
 *   - the tables' CHECKs, keys and the one open run per worker, as the owner;
 *   - fn_worker_run_settle: the failure count, a lapsed pause and an active
 *     one, a lease closed once, the arguments it refuses, and the 90-day
 *     prune and its bound.
 *
 * fn_worker_job_spec answers only for the jobs WORKER_JOBS lists
 * (notifying-deliver, from 20261209130000, monitoring-evaluate, from
 * 20261209140000, and erpnext-sync, from 20261215100000), and the job
 * CHECK refuses a
 * worker row for any other name. The suite therefore re-issues
 * fn_worker_job_spec as the owner, answering for any job
 * named `test-worker-org-<stamp>…` (organization scope) or
 * `test-worker-duty-<stamp>…` (installation scope), inside the same
 * transaction as the statements that need it:
 *   - the fixture rows the API reads must be committed, so beforeAll writes
 *     them in one owner block that re-issues the function, inserts, and puts
 *     back the migration's definition (read with pg_get_functiondef at the
 *     block's start) before it commits; no other session ever sees the test
 *     jobs, and a test checks the definition came back unchanged. The rows
 *     stay valid: a CHECK is judged when a row is written, and nothing
 *     updates them afterwards (migration header item 3);
 *   - every other case runs in an owner block that re-issues the function
 *     and ends by raising its report, so nothing it did, the function
 *     included, is kept.
 * A real job's migration makes this unnecessary for that job; the suite can
 * keep its test jobs, which never reach the application.
 *
 * The owner steps go through the supabase CLI, about a second each, so the
 * suite batches them into one statement wherever it can.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { WORKER_JOBS } from "@/lib/runtime/worker-jobs";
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
  console.log("[worker_tables] SKIP_RLS_TESTS=1 — skipping suite.");
}

const F = {
  orgA: "e3e30000-0000-4000-8000-00000000000a",
  orgB: "e3e30000-0000-4000-8000-00000000000b",
  communityA: "e3e30000-0000-4000-8001-00000000000a",
  mgA: "e3e30000-0000-4000-8002-00000000000a",
  tenantA: "e3e30000-0000-4000-8005-00000000000a",
  workerA: "e3e30000-0000-4000-9000-00000000000a",
  workerB: "e3e30000-0000-4000-9000-00000000000b",
  duty: "e3e30000-0000-4000-9000-00000000000d",
};

const STAMP = Date.now();
const EMAIL = {
  managerA: `workers-mgr-a-${STAMP}@test.local`,
  superAdmin: `workers-sa-${STAMP}@test.local`,
  tenant: `workers-tenant-${STAMP}@test.local`,
  noRole: `workers-norole-${STAMP}@test.local`,
};

/** A test job's name: organization scope or a duty, with a suffix of the case's own. */
const orgJob = (suffix: string) => `test-worker-org-${STAMP}-${suffix}`;
const dutyJob = (suffix: string) => `test-worker-duty-${STAMP}-${suffix}`;

/** fn_worker_job_spec answering for this run's test jobs (see the file's comment). */
const TEST_SPEC = `
CREATE OR REPLACE FUNCTION public.fn_worker_job_spec(
  _job TEXT, OUT plugin TEXT, OUT scope TEXT, OUT kind TEXT, OUT failure_limit INTEGER, OUT while_off TEXT)
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $spec$
BEGIN
  IF _job LIKE 'test-worker-org-${STAMP}-%' THEN
    plugin := 'operations'; scope := 'org'; kind := 'database'; failure_limit := 3; while_off := 'skip';
  ELSIF _job LIKE 'test-worker-duty-${STAMP}-%' THEN
    plugin := 'operations'; scope := 'installation'; kind := 'database'; failure_limit := 3; while_off := 'run';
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
  if (!result.ok) throw new Error(`[worker_tables] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

function ownerRun(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[worker_tables] owner statement failed: ${result.output}`);
}

/**
 * Runs PL/pgSQL as the owner with the test jobs known, in a block that always
 * ends by raising its report (so nothing it did is kept), and returns the
 * report. `body` sets `v_out` (jsonb) or adds to `v_res` through `step`;
 * `declare` adds variables.
 */
function ownerReport<T>(body: string, declare = ""): T {
  const result = runAsDatabaseOwner(
    [
      "DO $report$",
      `DECLARE v_out jsonb; v_res jsonb := '{}'; v_state text; v_detail text; v_con text; v_msg text; ${declare}`,
      "BEGIN",
      WITH_TEST_SPEC,
      body,
      "  RAISE EXCEPTION 'REPORT|%', COALESCE(v_out, v_res);",
      "END",
      "$report$",
    ].join("\n"),
  );
  const match = /REPORT\|(.*)/.exec(result.output);
  if (!match) throw new Error(`[worker_tables] owner report failed: ${result.output}`);
  return JSON.parse(match[1]) as T;
}

interface StepResult {
  ok: boolean;
  sqlstate?: string;
  detail?: string | null;
  constraint?: string | null;
  message?: string;
}

/** PL/pgSQL that runs `sql` in a sub-transaction and records how it ended in `v_res` under `name`. */
function step(name: string, sql: string): string {
  return [
    "  BEGIN",
    `    ${sql};`,
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', true));`,
    "  EXCEPTION WHEN OTHERS THEN",
    "    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_detail = PG_EXCEPTION_DETAIL, v_con = CONSTRAINT_NAME, v_msg = MESSAGE_TEXT;",
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', false, 'sqlstate', v_state, 'detail', v_detail, 'constraint', v_con, 'message', v_msg));`,
    "  END;",
  ].join("\n");
}

function expectConstraint(result: StepResult, constraint: string): void {
  expect(result, constraint).toMatchObject({ ok: false, constraint });
}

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
  if (error) throw new Error(`[worker_tables] fixture insert failed on ${table}: ${error.message}`);
}

function deleteTestWorkers(): void {
  // Deleting judges no CHECK; events and runs go by cascade.
  ownerRun(`DELETE FROM public.mgm_workers WHERE job LIKE 'test-worker-%'`);
}

async function cleanupFixtures(): Promise<void> {
  deleteTestWorkers();
  await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: Object.values(EMAIL) });
}

const TABLES = ["mgm_workers", "mgm_worker_events", "mgm_worker_runs"] as const;

const COLUMNS: Record<(typeof TABLES)[number], string[]> = {
  mgm_workers: [
    "id",
    "job",
    "scope_type",
    "org_id",
    "label",
    "created_by",
    "created_at",
    "paused_at",
    "paused_by",
    "paused_until",
    "ended_at",
    "ended_by",
    "failures_in_a_row",
    "cron_settled_runid",
  ],
  mgm_worker_events: ["id", "worker_id", "action", "actor_user_id", "paused_until", "at"],
  mgm_worker_runs: ["id", "worker_id", "started_at", "ended_at", "outcome", "counts", "error_code", "lease_expires_at"],
};

const ACCESS = `((w.scope_type = 'org'::text) AND user_can_access_org(w.org_id)) OR ((w.scope_type = 'installation'::text) AND is_super_admin())`;
const throughWorker = (table: string) =>
  `(EXISTS ( SELECT 1\n   FROM mgm_workers w\n  WHERE ((w.id = ${table}.worker_id) AND (${ACCESS}))))`;

let specDefinition: string;

desc("20261208120000_worker_tables.sql", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: F.orgA, name: "Workers Org A" },
      { id: F.orgB, name: "Workers Org B" },
    ]);
    await insertOrThrow(svc, "communities", { id: F.communityA, org_id: F.orgA, name: "Workers Comm A" });
    await insertOrThrow(svc, "microgrids", {
      id: F.mgA,
      community_id: F.communityA,
      name: "Workers MG A",
      currency: "UGX",
      timezone: "Africa/Kampala",
    });
    await insertOrThrow(svc, "tenants", {
      id: F.tenantA,
      microgrid_id: F.mgA,
      display_name: "Workers Tenant",
      primary_phone: "+256700000459",
    });

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: F.tenantA });
    noRole = await createTestUser({ email: EMAIL.noRole, role: null });

    specDefinition = ownerRows<{ def: string }>(
      `SELECT pg_get_functiondef('public.fn_worker_job_spec(text)'::regprocedure) AS def`,
    )[0].def;

    // One worker of A, one of B and one duty, each with a 'created' event and
    // a run, committed with the migration's fn_worker_job_spec put back.
    ownerRun(
      [
        "DO $fixture$",
        "DECLARE v_orig text := pg_get_functiondef('public.fn_worker_job_spec(text)'::regprocedure);",
        "BEGIN",
        WITH_TEST_SPEC,
        `  INSERT INTO public.mgm_workers (id, job, scope_type, org_id, label) VALUES
             ('${F.workerA}', '${orgJob("read")}', 'org', '${F.orgA}', 'Worker of A'),
             ('${F.workerB}', '${orgJob("read")}', 'org', '${F.orgB}', 'Worker of B'),
             ('${F.duty}', '${dutyJob("read")}', 'installation', NULL, 'A duty');`,
        `  INSERT INTO public.mgm_worker_events (worker_id, action)
             SELECT id, 'created' FROM public.mgm_workers WHERE id IN ('${F.workerA}', '${F.workerB}', '${F.duty}');`,
        `  INSERT INTO public.mgm_worker_runs (worker_id, started_at, ended_at, outcome, counts)
             SELECT id, now() - interval '1 minute', now(), 'succeeded', '{"n": 1}'::jsonb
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

  it("the fixture put fn_worker_job_spec back as the migrations wrote it, answering NULL for every name but WORKER_JOBS' jobs", () => {
    const after = ownerRows<{
      def: string;
      test_job: boolean;
      any_job: boolean;
      monitoring: string | null;
      notifying: string | null;
      erpnext: string | null;
    }>(
      `SELECT pg_get_functiondef('public.fn_worker_job_spec(text)'::regprocedure) AS def,
              public.fn_worker_job_spec('${orgJob("read")}') IS NULL AS test_job,
              public.fn_worker_job_spec('operation-retention') IS NULL AS any_job,
              (public.fn_worker_job_spec('monitoring-evaluate')).plugin AS monitoring,
              (public.fn_worker_job_spec('notifying-deliver')).plugin AS notifying,
              (public.fn_worker_job_spec('erpnext-sync')).plugin AS erpnext`,
    )[0];
    expect(after).toEqual({
      def: specDefinition,
      test_job: true,
      any_job: true,
      monitoring: "monitoring",
      notifying: "notifying",
      erpnext: "erpnext",
    });
    // The newest migration's jobs (worker-jobs.test.ts compares their fields), and no other WHEN.
    const whens = [...specDefinition.replace(/--[^\n]*/g, "").matchAll(/\bWHEN\s+'([^']+)'/g)].map((m) => m[1]).sort();
    expect(whens).toEqual(Object.keys(WORKER_JOBS).sort());
  });

  it("pins each table's columns", () => {
    for (const table of TABLES) {
      const columns = ownerRows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = '${table}' ORDER BY ordinal_position`,
      ).map((r) => r.column_name);
      expect(columns, table).toEqual(COLUMNS[table]);
    }
  });

  it("each table has row security on (not forced), one FOR SELECT policy TO authenticated, and is not in supabase_realtime", () => {
    const tables = ownerRows<{ name: string; rls: boolean; forced: boolean }>(
      `SELECT relname AS name, relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname IN (${TABLES.map((t) => `'${t}'`).join(", ")}) ORDER BY 1`,
    );
    expect(tables).toEqual(
      [...TABLES].sort().map((name) => ({ name, rls: true, forced: false })),
    );
    const policies = ownerRows<{ table: string; name: string; cmd: string; roles: string; permissive: string; qual: string; with_check: string | null }>(
      `SELECT tablename AS table, policyname AS name, cmd, roles::text AS roles, permissive, qual, with_check FROM pg_policies
        WHERE schemaname = 'public' AND tablename IN (${TABLES.map((t) => `'${t}'`).join(", ")}) ORDER BY 1`,
    );
    expect(policies).toEqual([
      {
        table: "mgm_worker_events",
        name: "Staff can read the events of workers they can access",
        cmd: "SELECT",
        roles: "{authenticated}",
        permissive: "PERMISSIVE",
        qual: throughWorker("mgm_worker_events"),
        with_check: null,
      },
      {
        table: "mgm_worker_runs",
        name: "Staff can read the runs of workers they can access",
        cmd: "SELECT",
        roles: "{authenticated}",
        permissive: "PERMISSIVE",
        qual: throughWorker("mgm_worker_runs"),
        with_check: null,
      },
      {
        table: "mgm_workers",
        name: "Staff can read the workers they can access",
        cmd: "SELECT",
        roles: "{authenticated}",
        permissive: "PERMISSIVE",
        qual: `(${ACCESS.replaceAll("w.", "")})`,
        with_check: null,
      },
    ]);
    expect(
      ownerRows(
        `SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename IN (${TABLES.map((t) => `'${t}'`).join(", ")})`,
      ),
    ).toEqual([]);
  });

  it("authenticated and service_role hold SELECT alone; anon and mgm_agent hold nothing; no column grant reopens a write", () => {
    const privileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"];
    const roles = ["authenticated", "service_role", "anon", "mgm_agent"];
    const rows = ownerRows<{ table: string; role: string; privilege: string; held: boolean }>(
      `SELECT t AS table, r AS role, p AS privilege, has_table_privilege(r, 'public.' || t, p) AS held
         FROM unnest(ARRAY[${TABLES.map((t) => `'${t}'`).join(", ")}]) AS t,
              unnest(ARRAY[${roles.map((r) => `'${r}'`).join(", ")}]) AS r,
              unnest(ARRAY[${privileges.map((p) => `'${p}'`).join(", ")}]) AS p`,
    );
    expect(rows).toHaveLength(TABLES.length * roles.length * privileges.length);
    for (const row of rows) {
      const expected = row.privilege === "SELECT" && (row.role === "authenticated" || row.role === "service_role");
      expect(row.held, `${row.role} ${row.privilege} ${row.table}`).toBe(expected);
    }
    const columns = ownerRows<{ writes: boolean; agent_reads: boolean; anon_reads: boolean }>(
      `SELECT bool_or(has_any_column_privilege(r, 'public.' || t, 'INSERT, UPDATE, REFERENCES')) AS writes,
              bool_or(r = 'mgm_agent' AND has_any_column_privilege(r, 'public.' || t, 'SELECT')) AS agent_reads,
              bool_or(r = 'anon' AND has_any_column_privilege(r, 'public.' || t, 'SELECT')) AS anon_reads
         FROM unnest(ARRAY[${TABLES.map((t) => `'${t}'`).join(", ")}]) AS t,
              unnest(ARRAY[${roles.map((r) => `'${r}'`).join(", ")}]) AS r`,
    );
    expect(columns).toEqual([{ writes: false, agent_reads: false, anon_reads: false }]);
  });

  it("fn_worker_run_settle is SECURITY DEFINER, owned by postgres, pinned, and executable by no role but its owner; fn_worker_job_spec is IMMUTABLE and closed alike", () => {
    const rows = ownerRows<{
      fn: string;
      definer: boolean;
      volatility: string;
      owner: string;
      config: string;
      args: string;
      authenticated: boolean;
      anon: boolean;
      service_role: boolean;
      mgm_agent: boolean;
      acl: string | null;
    }>(
      `SELECT p.proname AS fn, p.prosecdef AS definer, p.provolatile::text AS volatility,
              pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS config,
              pg_get_function_identity_arguments(p.oid) AS args,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              has_function_privilege('mgm_agent', p.oid, 'EXECUTE') AS mgm_agent,
              p.proacl::text AS acl
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fn_worker_job_spec', 'fn_worker_run_settle')
        ORDER BY 1`,
    );
    const closed = { owner: "postgres", authenticated: false, anon: false, service_role: false, mgm_agent: false, acl: "{postgres=X/postgres}" };
    expect(rows).toEqual([
      {
        fn: "fn_worker_job_spec",
        definer: false,
        volatility: "i",
        config: '{"search_path=public, pg_temp"}',
        args: "_job text, OUT plugin text, OUT scope text, OUT kind text, OUT failure_limit integer, OUT while_off text",
        ...closed,
      },
      {
        fn: "fn_worker_run_settle",
        definer: true,
        volatility: "v",
        config: '{"search_path=public, pg_temp"}',
        args: "_worker_id uuid, _outcome text, _counts jsonb, _error_code text, _run_id uuid, _started_at timestamp with time zone",
        ...closed,
      },
    ]);
  });

  // ── Through the database API ───────────────────────────────────────────

  it("anon, authenticated and service_role cannot insert, update or delete a row of any of the three tables", async () => {
    const svc = await serviceClient();
    const writers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["org manager", managerA.client],
      ["super admin", superAdmin.client],
      ["service_role", svc],
    ];
    const rowOf: Record<(typeof TABLES)[number], Record<string, unknown>> = {
      mgm_workers: { job: orgJob("api"), scope_type: "org", org_id: F.orgA, label: "From the API" },
      mgm_worker_events: { worker_id: F.workerA, action: "resumed" },
      mgm_worker_runs: { worker_id: F.workerA, outcome: "succeeded", ended_at: new Date().toISOString() },
    };
    const idOf: Record<(typeof TABLES)[number], string> = {
      mgm_workers: F.workerA,
      mgm_worker_events: F.workerA,
      mgm_worker_runs: F.workerA,
    };
    for (const [who, client] of writers) {
      for (const table of TABLES) {
        const key = table === "mgm_workers" ? "id" : "worker_id";
        const ins = await client.from(table).insert(rowOf[table]);
        expectApiRoleRefused(ins.error, `${who} insert ${table}`);
        const upd = await client.from(table).update({ id: crypto.randomUUID() }).eq(key, idOf[table]);
        expectApiRoleRefused(upd.error, `${who} update ${table}`);
        const del = await client.from(table).delete().eq(key, idOf[table]);
        expectApiRoleRefused(del.error, `${who} delete ${table}`);
      }
    }
    const kept = ownerRows<{ workers: number; events: number; runs: number; failures: number }>(
      `SELECT (SELECT count(*)::int FROM public.mgm_workers WHERE id = '${F.workerA}') AS workers,
              (SELECT count(*)::int FROM public.mgm_worker_events WHERE worker_id = '${F.workerA}') AS events,
              (SELECT count(*)::int FROM public.mgm_worker_runs WHERE worker_id = '${F.workerA}') AS runs,
              (SELECT failures_in_a_row FROM public.mgm_workers WHERE id = '${F.workerA}') AS failures`,
    );
    expect(kept).toEqual([{ workers: 1, events: 1, runs: 1, failures: 0 }]);
  });

  it("no API role can call fn_worker_run_settle or fn_worker_job_spec", async () => {
    const svc = await serviceClient();
    const callers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["org manager", managerA.client],
      ["super admin", superAdmin.client],
      ["service_role", svc],
    ];
    for (const [who, client] of callers) {
      const settle = await client.rpc("fn_worker_run_settle", { _worker_id: F.workerA, _outcome: "failed", _error_code: "x" });
      expectApiRoleRefused(settle.error, `${who} fn_worker_run_settle`);
      const spec = await client.rpc("fn_worker_job_spec", { _job: orgJob("read") });
      expectApiRoleRefused(spec.error, `${who} fn_worker_job_spec`);
    }
    expect(ownerRows<{ failures: number }>(`SELECT failures_in_a_row AS failures FROM public.mgm_workers WHERE id = '${F.workerA}'`)).toEqual([
      { failures: 0 },
    ]);
  });

  it("an org manager reads their organization's workers, events and runs, and not another organization's or the installation's", async () => {
    for (const table of TABLES) {
      const key = table === "mgm_workers" ? "id" : "worker_id";
      const { data, error } = await managerA.client.from(table).select(key).in(key, [F.workerA, F.workerB, F.duty]);
      expect(error, table).toBeNull();
      expect((data as unknown as Record<string, string>[]).map((r) => r[key]), table).toEqual([F.workerA]);
    }
  });

  it("a super admin reads the installation's workers, events and runs, and every organization's", async () => {
    for (const table of TABLES) {
      const key = table === "mgm_workers" ? "id" : "worker_id";
      const { data, error } = await superAdmin.client.from(table).select(key).in(key, [F.workerA, F.workerB, F.duty]);
      expect(error, table).toBeNull();
      expect((data as unknown as Record<string, string>[]).map((r) => r[key]).sort(), table).toEqual(
        [F.workerA, F.workerB, F.duty].sort(),
      );
    }
  });

  it("a tenant-only person and a person with no role read nothing", async () => {
    for (const [who, client] of [
      ["tenant", tenantUser.client],
      ["no role", noRole.client],
    ] as const) {
      for (const table of TABLES) {
        const { data, error } = await client.from(table).select("*");
        expect(error, `${who} ${table}`).toBeNull();
        expect(data, `${who} ${table}`).toEqual([]);
      }
    }
  });

  it("anon and an agent token, even a super admin's, are refused every table", async () => {
    const agent = clientAs(await mintAgentJwt(superAdmin.userId));
    for (const [who, client] of [
      ["anon", anonClient()],
      ["agent", agent],
    ] as const) {
      for (const table of TABLES) {
        const { error } = await client.from(table).select("*");
        expectApiRoleRefused(error, `${who} ${table}`);
      }
    }
  });

  // ── The tables' rules, as the owner ────────────────────────────────────

  it("the CHECKs, the keys and the one open run per worker hold", () => {
    const worker = (job: string, scope: string, org: string | null, extra = "") =>
      `INSERT INTO public.mgm_workers (job, scope_type, org_id, label${extra ? ", paused_at, paused_until" : ""})
         VALUES ('${job}', '${scope}', ${org ? `'${org}'` : "NULL"}, 'L'${extra})`;
    const run = (cols: string, values: string) =>
      `INSERT INTO public.mgm_worker_runs (worker_id, ${cols}) VALUES ('${F.workerA}', ${values})`;
    const r = ownerReport<Record<string, StepResult>>(
      [
        step("unknown_job", worker("operation-retention", "installation", null)),
        step("org_job", worker(orgJob("c1"), "org", F.orgA)),
        step("org_job_as_duty", worker(orgJob("c2"), "installation", null)),
        step("duty_as_org_job", worker(dutyJob("c3"), "org", F.orgA)),
        step("org_scope_without_org", worker(orgJob("c4"), "org", null)),
        step("duty_with_org", worker(dutyJob("c5"), "installation", F.orgA)),
        step("bad_scope", worker(orgJob("c6"), "microgrid", F.orgA)),
        step("same_job_same_org", worker(orgJob("read"), "org", F.orgA)),
        step("same_job_other_org", worker(orgJob("c1"), "org", F.orgB)),
        step("duty_twice", worker(dutyJob("read"), "installation", null)),
        step("empty_label", `INSERT INTO public.mgm_workers (job, scope_type, org_id, label) VALUES ('${orgJob("c7")}', 'org', '${F.orgA}', '')`),
        step("duty_pause_24h", worker(dutyJob("c8"), "installation", null, ", now(), now() + interval '24 hours'")),
        step("duty_pause_over_24h", worker(dutyJob("c9"), "installation", null, ", now(), now() + interval '24 hours 1 second'")),
        step("org_pause_over_24h", worker(orgJob("c10"), "org", F.orgA, ", now(), now() + interval '7 days'")),
        step("pause_ends_before_start", worker(orgJob("c11"), "org", F.orgA, ", now(), now()")),
        step("pause_without_end", `INSERT INTO public.mgm_workers (job, scope_type, org_id, label, paused_at) VALUES ('${orgJob("c12")}', 'org', '${F.orgA}', 'L', now())`),
        step("duty_ended", `UPDATE public.mgm_workers SET ended_at = now() WHERE id = '${F.duty}'`),
        step("org_ended", `UPDATE public.mgm_workers SET ended_at = now() WHERE id = '${F.workerA}'`),
        step("negative_failures", `UPDATE public.mgm_workers SET failures_in_a_row = -1 WHERE id = '${F.workerA}'`),
        step("event_bad_action", `INSERT INTO public.mgm_worker_events (worker_id, action) VALUES ('${F.workerA}', 'disabled')`),
        step("event_paused_without_until", `INSERT INTO public.mgm_worker_events (worker_id, action) VALUES ('${F.workerA}', 'paused')`),
        step("event_resumed_with_until", `INSERT INTO public.mgm_worker_events (worker_id, action, paused_until) VALUES ('${F.workerA}', 'resumed', now())`),
        step("event_paused", `INSERT INTO public.mgm_worker_events (worker_id, action, paused_until) VALUES ('${F.workerA}', 'paused', now() + interval '1 hour')`),
        step("run_bad_outcome", run("ended_at, outcome", "now(), 'cancelled'")),
        step("run_open_without_lease", run("outcome", "NULL")),
        step("run_end_without_outcome", run("ended_at, lease_expires_at", "now(), now() + interval '1 minute'")),
        step("run_failed_without_code", run("ended_at, outcome", "now(), 'failed'")),
        step("run_succeeded_with_code", run("ended_at, outcome, error_code", "now(), 'succeeded', 'x'")),
        step("run_bad_code", run("ended_at, outcome, error_code", "now(), 'failed', 'not a code'")),
        step("run_counts_array", run("ended_at, outcome, counts", "now(), 'succeeded', '[1]'")),
        step("run_counts_large", run("ended_at, outcome, counts", `now(), 'succeeded', jsonb_build_object('k', repeat('a', 4100))`)),
        step("run_ends_before_start", run("started_at, ended_at, outcome", "now(), now() - interval '1 second', 'skipped'")),
        step("run_open", run("lease_expires_at", "now() + interval '5 minutes'")),
        step("run_open_twice", run("lease_expires_at", "now() + interval '5 minutes'")),
        step("run_lease_before_start", `INSERT INTO public.mgm_worker_runs (worker_id, lease_expires_at) VALUES ('${F.workerB}', now())`),
      ].join("\n"),
    );
    expect(r.unknown_job).toMatchObject({ ok: false, sqlstate: "23514" });
    expect(["mgm_workers_job_known", "mgm_workers_scope_is_job_scope"]).toContain(r.unknown_job.constraint);
    expect(r.org_job).toEqual({ ok: true });
    expectConstraint(r.org_job_as_duty, "mgm_workers_scope_is_job_scope");
    expectConstraint(r.duty_as_org_job, "mgm_workers_scope_is_job_scope");
    expectConstraint(r.org_scope_without_org, "mgm_workers_org_when_org_scope");
    expectConstraint(r.duty_with_org, "mgm_workers_org_when_org_scope");
    expect(r.bad_scope).toMatchObject({ ok: false, sqlstate: "23514" });
    expect(r.same_job_same_org).toMatchObject({ ok: false, sqlstate: "23505", constraint: "mgm_workers_job_org_key" });
    expect(r.same_job_other_org).toEqual({ ok: true });
    expect(r.duty_twice).toMatchObject({ ok: false, sqlstate: "23505", constraint: "mgm_workers_job_org_key" });
    expectConstraint(r.empty_label, "mgm_workers_label_shape");
    expect(r.duty_pause_24h).toEqual({ ok: true });
    expectConstraint(r.duty_pause_over_24h, "mgm_workers_duty_pause_bounded");
    expect(r.org_pause_over_24h).toEqual({ ok: true });
    expectConstraint(r.pause_ends_before_start, "mgm_workers_pause_ends_after_start");
    expectConstraint(r.pause_without_end, "mgm_workers_pause_whole");
    expectConstraint(r.duty_ended, "mgm_workers_duty_never_ends");
    expect(r.org_ended).toEqual({ ok: true });
    expectConstraint(r.negative_failures, "mgm_workers_failures_not_negative");
    expectConstraint(r.event_bad_action, "mgm_worker_events_action_known");
    expectConstraint(r.event_paused_without_until, "mgm_worker_events_paused_until_when_paused");
    expectConstraint(r.event_resumed_with_until, "mgm_worker_events_paused_until_when_paused");
    expect(r.event_paused).toEqual({ ok: true });
    expectConstraint(r.run_bad_outcome, "mgm_worker_runs_outcome_known");
    expectConstraint(r.run_open_without_lease, "mgm_worker_runs_open_is_leased");
    expectConstraint(r.run_end_without_outcome, "mgm_worker_runs_ended_when_outcome");
    expectConstraint(r.run_failed_without_code, "mgm_worker_runs_error_when_failed");
    expectConstraint(r.run_succeeded_with_code, "mgm_worker_runs_error_when_failed");
    expectConstraint(r.run_bad_code, "mgm_worker_runs_error_code_shape");
    expectConstraint(r.run_counts_array, "mgm_worker_runs_counts_is_object");
    expectConstraint(r.run_counts_large, "mgm_worker_runs_counts_small");
    expectConstraint(r.run_ends_before_start, "mgm_worker_runs_ended_after_started");
    expect(r.run_open).toEqual({ ok: true });
    expect(r.run_open_twice).toMatchObject({ ok: false, sqlstate: "23505", constraint: "mgm_worker_runs_one_open_idx" });
    expectConstraint(r.run_lease_before_start, "mgm_worker_runs_lease_after_start");
  });

  // ── fn_worker_run_settle ───────────────────────────────────────────────

  /** PL/pgSQL that creates worker `v_w` of organization A for a job of its own. */
  const newWorker = (suffix: string, pause = "NULL, NULL, NULL") =>
    `v_w := gen_random_uuid();
     INSERT INTO public.mgm_workers (id, job, scope_type, org_id, label, paused_at, paused_by, paused_until)
       VALUES (v_w, '${orgJob(suffix)}', 'org', '${F.orgA}', 'Settle', ${pause});`;
  const failures = "(SELECT failures_in_a_row FROM public.mgm_workers WHERE id = v_w)";

  it("counts failed runs in a row, keeps the count over a skipped run and resets it on a succeeded one, recording each run", () => {
    const report = ownerReport<{
      counts: number[];
      runs: { outcome: string; error_code: string | null; counts: unknown; ordered: boolean }[];
      returned: boolean;
    }>(
      `${newWorker("count")}
       v_counts := '[]';
       v_r1 := public.fn_worker_run_settle(v_w, 'failed', NULL, 'boom');
       v_counts := v_counts || to_jsonb(${failures});
       PERFORM public.fn_worker_run_settle(v_w, 'failed', '{"tried": 2}', '57014');
       v_counts := v_counts || to_jsonb(${failures});
       PERFORM public.fn_worker_run_settle(v_w, 'skipped');
       v_counts := v_counts || to_jsonb(${failures});
       PERFORM public.fn_worker_run_settle(v_w, 'succeeded', '{"ended": 3, "deleted": 4}');
       v_counts := v_counts || to_jsonb(${failures});
       PERFORM public.fn_worker_run_settle(v_w, 'failed', NULL, 'statement_timeout');
       v_counts := v_counts || to_jsonb(${failures});
       v_out := jsonb_build_object(
         'counts', v_counts,
         'returned', EXISTS (SELECT 1 FROM public.mgm_worker_runs WHERE id = v_r1 AND worker_id = v_w),
         'runs', (SELECT jsonb_agg(jsonb_build_object('outcome', outcome, 'error_code', error_code, 'counts', counts,
                                                      'ordered', ended_at >= started_at AND lease_expires_at IS NULL)
                                   ORDER BY ended_at)
                    FROM public.mgm_worker_runs WHERE worker_id = v_w));`,
      "v_w uuid; v_r1 uuid; v_counts jsonb;",
    );
    expect(report.counts).toEqual([1, 2, 2, 0, 1]);
    expect(report.returned).toBe(true);
    expect(report.runs).toEqual([
      { outcome: "failed", error_code: "boom", counts: null, ordered: true },
      { outcome: "failed", error_code: "57014", counts: { tried: 2 }, ordered: true },
      { outcome: "skipped", error_code: null, counts: null, ordered: true },
      { outcome: "succeeded", error_code: null, counts: { ended: 3, deleted: 4 }, ordered: true },
      { outcome: "failed", error_code: "statement_timeout", counts: null, ordered: true },
    ]);
  });

  it("clears a lapsed pause (paused_until <= now()) with a 'resumed' event and no actor, and leaves an active one", () => {
    const pausedBy = `(SELECT id FROM auth.users WHERE email = '${EMAIL.superAdmin}')`;
    const state = (name: string) =>
      `v_res := v_res || jsonb_build_object('${name}', (SELECT jsonb_build_object(
          'paused', w.paused_at IS NOT NULL AND w.paused_until IS NOT NULL,
          'paused_by', w.paused_by IS NOT NULL,
          'events', (SELECT COALESCE(jsonb_agg(jsonb_build_object('action', e.action, 'actor', e.actor_user_id, 'until', e.paused_until)), '[]')
                       FROM public.mgm_worker_events e WHERE e.worker_id = w.id))
        FROM public.mgm_workers w WHERE w.id = v_w));`;
    const r = ownerReport<Record<string, { paused: boolean; paused_by: boolean; events: { action: string; actor: string | null; until: string | null }[] }>>(
      [
        newWorker("lapsed", `now() - interval '2 hours', ${pausedBy}, now() - interval '1 hour'`),
        "PERFORM public.fn_worker_run_settle(v_w, 'skipped');",
        state("lapsed"),
        "PERFORM public.fn_worker_run_settle(v_w, 'skipped');",
        state("lapsed_again"),
        newWorker("boundary", `now() - interval '2 hours', ${pausedBy}, now()`),
        "PERFORM public.fn_worker_run_settle(v_w, 'failed', NULL, 'x');",
        state("boundary"),
        newWorker("active", `now() - interval '1 hour', ${pausedBy}, now() + interval '1 second'`),
        "PERFORM public.fn_worker_run_settle(v_w, 'skipped');",
        state("active"),
        newWorker("never"),
        "PERFORM public.fn_worker_run_settle(v_w, 'succeeded');",
        state("never"),
      ].join("\n"),
      "v_w uuid;",
    );
    const resumed = [{ action: "resumed", actor: null, until: null }];
    expect(r.lapsed).toEqual({ paused: false, paused_by: false, events: resumed });
    // Only the first settle after the pause lapsed records it.
    expect(r.lapsed_again).toEqual({ paused: false, paused_by: false, events: resumed });
    expect(r.boundary).toEqual({ paused: false, paused_by: false, events: resumed });
    expect(r.active).toEqual({ paused: true, paused_by: true, events: [] });
    expect(r.never).toEqual({ paused: false, paused_by: false, events: [] });
  });

  it("closes an application job's open run once, for its own worker only", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        newWorker("lease"),
        "v_other := v_w;",
        newWorker("lease2"),
        "v_run := gen_random_uuid();",
        "INSERT INTO public.mgm_worker_runs (id, worker_id, started_at, lease_expires_at) VALUES (v_run, v_w, now() - interval '1 minute', now() + interval '4 minutes');",
        step("other_worker", "PERFORM public.fn_worker_run_settle(v_other, 'succeeded', NULL, NULL, v_run)"),
        step("with_start", "PERFORM public.fn_worker_run_settle(v_w, 'succeeded', NULL, NULL, v_run, now())"),
        step("close", "v_got := public.fn_worker_run_settle(v_w, 'failed', '{\"organizations\": 2}', 'pull_failed', v_run)"),
        step("close_again", "PERFORM public.fn_worker_run_settle(v_w, 'succeeded', NULL, NULL, v_run)"),
        step("unknown_run", "PERFORM public.fn_worker_run_settle(v_w, 'succeeded', NULL, NULL, gen_random_uuid())"),
        "v_res := v_res || jsonb_build_object('same_id', v_got = v_run, 'failures', (SELECT failures_in_a_row FROM public.mgm_workers WHERE id = v_w),",
        "  'closed', (SELECT jsonb_agg(jsonb_build_object('outcome', outcome, 'lease', lease_expires_at IS NOT NULL, 'ended', ended_at >= started_at)) FROM public.mgm_worker_runs WHERE worker_id = v_w));",
      ].join("\n"),
      "v_w uuid; v_other uuid; v_run uuid; v_got uuid;",
    );
    const s = r as Record<string, StepResult>;
    expect(s.other_worker).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_run_not_open" });
    expect(s.with_start).toMatchObject({ ok: false, sqlstate: "22023", detail: "worker_run_arguments" });
    expect(s.close).toEqual({ ok: true });
    expect(s.close_again).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_run_not_open" });
    expect(s.unknown_run).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_run_not_open" });
    expect(r.same_id).toBe(true);
    expect(r.failures).toBe(1);
    // The lease's expiry stays on the closed run as its history.
    expect(r.closed).toEqual([{ outcome: "failed", lease: true, ended: true }]);
  });

  it("refuses bad arguments and an unknown worker, and leaves the run's own rules to the table", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        newWorker("args"),
        step("no_worker", "PERFORM public.fn_worker_run_settle(NULL, 'succeeded')"),
        step("no_outcome", "PERFORM public.fn_worker_run_settle(v_w, NULL)"),
        step("bad_outcome", "PERFORM public.fn_worker_run_settle(v_w, 'cancelled')"),
        step("unknown_worker", "PERFORM public.fn_worker_run_settle(gen_random_uuid(), 'succeeded')"),
        step("failed_without_code", "PERFORM public.fn_worker_run_settle(v_w, 'failed')"),
        step("succeeded_with_code", "PERFORM public.fn_worker_run_settle(v_w, 'succeeded', NULL, 'x')"),
        step("counts_array", "PERFORM public.fn_worker_run_settle(v_w, 'succeeded', '[]')"),
        step("future_start", "PERFORM public.fn_worker_run_settle(v_w, 'succeeded', NULL, NULL, NULL, now() + interval '1 hour')"),
        step("given_start", "PERFORM public.fn_worker_run_settle(v_w, 'succeeded', NULL, NULL, NULL, now() - interval '3 minutes')"),
        "v_res := v_res || jsonb_build_object('started', (SELECT jsonb_agg(started_at = now() - interval '3 minutes') FROM public.mgm_worker_runs WHERE worker_id = v_w),",
        "  'failures', to_jsonb((SELECT failures_in_a_row FROM public.mgm_workers WHERE id = v_w)));",
      ].join("\n"),
      "v_w uuid;",
    );
    for (const name of ["no_worker", "no_outcome", "bad_outcome"]) {
      expect(r[name], name).toMatchObject({ ok: false, sqlstate: "22023", detail: "worker_run_arguments" });
    }
    expect(r.unknown_worker).toMatchObject({ ok: false, sqlstate: "P0002", detail: "worker_not_found" });
    expectConstraint(r.failed_without_code, "mgm_worker_runs_error_when_failed");
    expectConstraint(r.succeeded_with_code, "mgm_worker_runs_error_when_failed");
    expectConstraint(r.counts_array, "mgm_worker_runs_counts_is_object");
    expectConstraint(r.future_start, "mgm_worker_runs_ended_after_started");
    expect(r.given_start).toEqual({ ok: true });
    const rest = r as unknown as { started: boolean[]; failures: number };
    // Only the run with a given start was kept; a refused settle changes nothing.
    expect(rest.started).toEqual([true]);
    expect(rest.failures).toBe(0);
  });

  it("deletes at most 100 of the worker's runs older than 90 days a call, oldest first, and no other run", () => {
    const report = ownerReport<{
      after_first: { old: number; recent: number; total: number; oldest_left_rank: number };
      after_second: { old: number; recent: number; total: number };
      other_worker_old: number;
    }>(
      `${newWorker("prune")}
       v_other := v_w;
       INSERT INTO public.mgm_worker_runs (worker_id, started_at, ended_at, outcome)
         SELECT v_other, now() - interval '200 days', now() - interval '200 days', 'succeeded';
       ${newWorker("prune2")}
       -- 105 runs past 90 days, the n-th oldest started n minutes after 120 days ago,
       -- and 3 within it (89 days, and the edge of 90 days less a minute).
       INSERT INTO public.mgm_worker_runs (worker_id, started_at, ended_at, outcome)
         SELECT v_w, now() - interval '120 days' + n * interval '1 minute', now() - interval '120 days' + n * interval '1 minute', 'succeeded'
           FROM generate_series(1, 105) AS n;
       INSERT INTO public.mgm_worker_runs (worker_id, started_at, ended_at, outcome, error_code) VALUES
         (v_w, now() - interval '89 days', now() - interval '89 days', 'succeeded', NULL),
         (v_w, now() - interval '90 days' + interval '1 minute', now() - interval '90 days' + interval '1 minute', 'skipped', NULL),
         (v_w, now() - interval '1 day', now() - interval '1 day', 'failed', 'x');
       PERFORM public.fn_worker_run_settle(v_w, 'succeeded');
       v_out := jsonb_build_object('after_first', (SELECT jsonb_build_object(
           'old', count(*) FILTER (WHERE started_at < now() - interval '90 days'),
           'recent', count(*) FILTER (WHERE started_at >= now() - interval '90 days'),
           'total', count(*),
           'oldest_left_rank', (SELECT round(extract(epoch FROM min(started_at) - (now() - interval '120 days')) / 60)
                                  FROM public.mgm_worker_runs WHERE worker_id = v_w))
         FROM public.mgm_worker_runs WHERE worker_id = v_w));
       PERFORM public.fn_worker_run_settle(v_w, 'succeeded');
       v_out := v_out || jsonb_build_object('after_second', (SELECT jsonb_build_object(
           'old', count(*) FILTER (WHERE started_at < now() - interval '90 days'),
           'recent', count(*) FILTER (WHERE started_at >= now() - interval '90 days'),
           'total', count(*))
         FROM public.mgm_worker_runs WHERE worker_id = v_w),
         'other_worker_old', (SELECT count(*) FROM public.mgm_worker_runs WHERE worker_id = v_other));`,
      "v_w uuid; v_other uuid;",
    );
    // 5 old runs left (ranks 101 to 105), the 3 recent and the run just recorded.
    expect(report.after_first).toEqual({ old: 5, recent: 4, total: 9, oldest_left_rank: 101 });
    expect(report.after_second).toEqual({ old: 0, recent: 5, total: 5 });
    expect(report.other_worker_old).toBe(1);
  });

  it("never deletes an open run (a lease), however old its start", () => {
    const report = ownerReport<{ kept: boolean }>(
      `${newWorker("old-lease")}
       INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at)
         VALUES (v_w, now() - interval '91 days', now() - interval '91 days' + interval '5 minutes')
         RETURNING id INTO v_run;
       PERFORM public.fn_worker_run_settle(v_w, 'skipped');
       v_out := jsonb_build_object('kept', EXISTS (SELECT 1 FROM public.mgm_worker_runs WHERE id = v_run AND outcome IS NULL));`,
      "v_w uuid; v_run uuid;",
    );
    expect(report.kept).toBe(true);
  });

  it("never deletes the run it has just recorded, however old its start", () => {
    const report = ownerReport<{ kept: boolean }>(
      `${newWorker("ancient")}
       v_run := public.fn_worker_run_settle(v_w, 'succeeded', NULL, NULL, NULL, now() - interval '100 days');
       v_out := jsonb_build_object('kept', EXISTS (SELECT 1 FROM public.mgm_worker_runs WHERE id = v_run));`,
      "v_w uuid; v_run uuid;",
    );
    expect(report.kept).toBe(true);
  });
});
