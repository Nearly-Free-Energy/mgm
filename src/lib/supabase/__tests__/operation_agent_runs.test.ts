/**
 * operation_agent_runs.test.ts (migration 20261130120000)
 *
 * The agent run record (#133 A3-9; ADR-009 decisions 5 and 6;
 * docs/investigation-evidence.md § 9 and § 10), against a live local
 * Supabase:
 *   - definitions and privileges: row security on, one FOR SELECT policy
 *     through user_can_access_microgrid, SELECT the only privilege of
 *     authenticated and service_role, nothing for anon or mgm_agent; the two
 *     write functions SECURITY DEFINER with EXECUTE for authenticated alone;
 *     the guard and the shape check closed to every API role; no realtime;
 *     the column pin and the guard's enumeration;
 *   - the table's CHECK constraints, UNIQUE and foreign key, and the guard
 *     trigger, as the owner, since no API role can write;
 *   - direct writes refused; who reads what;
 *   - fn_operation_agent_run_reserve: each refusal in order, the one run per
 *     operation and the 24-hour cap under parallel callers, the stale-expiry
 *     rules;
 *   - fn_operation_agent_run_finish: each refusal, every terminal status, the
 *     bounds at and one over, a finish after the operation was cancelled;
 *   - the trace's shape and size checks;
 *   - cascade and the retention pass.
 *
 * The owner-only steps go through the supabase CLI, about a second each, so
 * the suite batches them into one statement wherever it can.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { SignJWT } from "jose";
import { addDaysToDateKey, dayKeyInZone } from "@/lib/timezone/day-key";
import { READ_REFUSALS } from "@/lib/assistant/harness/ports";
import type { OperationAgentRun } from "@/lib/types/domain";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  clientAs,
  LOCAL_SUPABASE_URL,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[operation_agent_runs] SKIP_RLS_TESTS=1 — skipping suite.");
}

const F = {
  orgA: "a39a0000-0000-4000-8000-00000000000a",
  orgB: "a39a0000-0000-4000-8000-00000000000b",
  orgC: "a39a0000-0000-4000-8000-00000000000c",
  communityA: "a39a0000-0000-4000-8001-00000000000a",
  communityB: "a39a0000-0000-4000-8001-00000000000b",
  communityC: "a39a0000-0000-4000-8001-00000000000c",
  mgA: "a39a0000-0000-4000-8002-000000000001",
  mgCascade: "a39a0000-0000-4000-8002-000000000002",
  mgRetention: "a39a0000-0000-4000-8002-000000000003",
  mgB: "a39a0000-0000-4000-8002-000000000004",
  mgC: "a39a0000-0000-4000-8002-000000000005",
  tenantA: "a39a0000-0000-4000-8005-00000000000a",
};

const ZONE = "Africa/Kampala";
const STAMP = Date.now();
const EMAIL = {
  managerA: `agentrun-mgr-a-${STAMP}@test.local`,
  managerB: `agentrun-mgr-b-${STAMP}@test.local`,
  superAdmin: `agentrun-sa-${STAMP}@test.local`,
  tenant: `agentrun-tenant-${STAMP}@test.local`,
  noRole: `agentrun-norole-${STAMP}@test.local`,
};

let managerA: TestUser;
let managerB: TestUser;
let superAdmin: TestUser;
let tenantUser: TestUser;
let noRole: TestUser;

// ── Fixture operations ──────────────────────────────────────────────────
// Operations are written as the owner in one statement (creating them through
// fn_operation_create would hit the ten-running bound), with ids this file
// knows: `a39a0000-0000-4000-9000-` and a letter for the organization and a
// counter. A's are for the one-off cases, C's for the cap and the parallel
// callers, B's for a manager of another organization.

const opId = (org: "a" | "b" | "c", n: number) => `a39a0000-0000-4000-9000-${org}${String(n).padStart(11, "0")}`;
const A_COUNT = 40;
const C_COUNT = 80;
const A_CANCELLED = A_COUNT + 1;

let nextA = 1;
/** The next unused running operation of organization A. */
function freshA(): string {
  if (nextA > A_COUNT) throw new Error("[operation_agent_runs] ran out of fixture operations of A");
  return opId("a", nextA++);
}

// ── Helpers ─────────────────────────────────────────────────────────────

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[operation_agent_runs] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

function ownerRun(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[operation_agent_runs] owner statement failed: ${result.output}`);
}

/** Several owner statements in one (`supabase db query` sends one), kept. */
function ownerBlock(sql: string): void {
  ownerRun(`DO $blk$ BEGIN ${sql}; END $blk$`);
}

/**
 * Runs PL/pgSQL as the owner in a block that always ends by raising its
 * report (so nothing it did is kept) and returns that report. `body` sets
 * `v_out` (jsonb); `declare` adds variables.
 */
function ownerReport<T>(body: string, declare = ""): T {
  const result = runAsDatabaseOwner(
    ["DO $report$", `DECLARE v_out jsonb; ${declare}`, "BEGIN", body, "  RAISE EXCEPTION 'REPORT|%', v_out;", "END", "$report$"].join("\n"),
  );
  const match = /REPORT\|(.*)/.exec(result.output);
  if (!match) throw new Error(`[operation_agent_runs] owner report failed: ${result.output}`);
  return JSON.parse(match[1]) as T;
}

interface CaseResult {
  name: string;
  ok: boolean;
  sqlstate?: string;
  detail?: string | null;
  constraint?: string | null;
  message?: string;
}

interface OwnerCase {
  name: string;
  /** The run the statement finds, written before it: none, or in that status. */
  run?: "none" | "running" | "completed" | "expired";
  /** With the run's started_by set to an existing user. */
  startedBy?: boolean;
  /** `{op}`, `{run}`, `{mg}`, `{org}` and `{user}` are replaced. */
  sql: string;
}

/**
 * Runs every case's statement in a sub-transaction of one owner statement,
 * each against an operation (and run) of its own, and reports how each ended.
 */
function ownerCases(cases: OwnerCase[]): Record<string, CaseResult> {
  const body = cases
    .map((c) => {
      const status = (c.run ?? "none") === "none" ? null : c.run;
      const startedAt = status === "running" ? "now()" : "now() - interval '1 minute'";
      const endedAt = status === "running" ? "NULL" : "now()";
      const steps = status === "completed" ? 1 : 0;
      const user = c.startedBy ? "(SELECT id FROM auth.users LIMIT 1)" : "NULL";
      return [
        `  v_op := gen_random_uuid(); v_run := gen_random_uuid();`,
        `  INSERT INTO public.operations (id, microgrid_id, org_id, window_date, window_tz, window_zone)`,
        `    VALUES (v_op, '${F.mgA}', '${F.orgA}', DATE '2026-01-01', '${ZONE}', 'microgrid');`,
        status
          ? `  INSERT INTO public.operation_agent_runs (id, operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, status, steps, started_at, ended_at, started_by)
               VALUES (v_run, v_op, '${F.mgA}', '${F.orgA}', 'h', '1.0', 'm', '${status}', ${steps}, ${startedAt}, ${endedAt}, ${user});`
          : "",
        `  BEGIN`,
        `    EXECUTE replace(replace(replace(replace(replace($q$${c.sql}$q$, '{op}', v_op::text), '{run}', v_run::text), '{mg}', '${F.mgA}'), '{org}', '${F.orgA}'), '{user}', coalesce((SELECT id::text FROM auth.users LIMIT 1), ''));`,
        `    v_res := v_res || jsonb_build_array(jsonb_build_object('name', '${c.name}', 'ok', true));`,
        `  EXCEPTION WHEN OTHERS THEN`,
        `    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_detail = PG_EXCEPTION_DETAIL, v_con = CONSTRAINT_NAME, v_msg = MESSAGE_TEXT;`,
        `    v_res := v_res || jsonb_build_array(jsonb_build_object('name', '${c.name}', 'ok', false, 'sqlstate', v_state, 'detail', v_detail, 'constraint', v_con, 'message', v_msg));`,
        `  END;`,
      ].join("\n");
    })
    .join("\n");
  const report = ownerReport<CaseResult[]>(
    `${body}\n  v_out := v_res;`,
    "v_res jsonb := '[]'; v_op uuid; v_run uuid; v_state text; v_detail text; v_con text; v_msg text;",
  );
  return Object.fromEntries(report.map((r) => [r.name, r]));
}

function insertRun(extra: Record<string, string | number> = {}, cols: Record<string, string> = {}): string {
  const values: Record<string, string> = {
    operation_id: "'{op}'",
    microgrid_id: "'{mg}'",
    org_id: "'{org}'",
    harness_id: "'h'",
    harness_version: "'1.0'",
    model_config_id: "'m'",
    ...cols,
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, String(v)])),
  };
  return `INSERT INTO public.operation_agent_runs (${Object.keys(values).join(", ")}) VALUES (${Object.values(values).join(", ")})`;
}

const FINISHED = { status: "'completed'", ended_at: "now()" };

function expectConstraint(result: CaseResult, constraint: string): void {
  expect(result.ok, constraint).toBe(false);
  expect(result.sqlstate, constraint).toBe("23514");
  expect(result.constraint, constraint).toBe(constraint);
}

function expectGuard(result: CaseResult, code: string): void {
  expect(result.ok, code).toBe(false);
  expect(result.sqlstate, code).toBe("55000");
  expect(result.detail, code).toBe(code);
}

function expectRefusal(
  error: { code?: string; details?: string; message?: string } | null,
  sqlstate: string,
  code: string,
  after?: string,
): void {
  expect(error, `expected ${code}`).not.toBeNull();
  expect(error?.code).toBe(sqlstate);
  expect(error?.details).toBe(code);
  expect(error?.message).toMatch(new RegExp(`^${code}:${after ? ` ${after}$` : ""}`));
}

function expectApiRoleRefused(error: { code?: string; message?: string } | null): void {
  expect(error).not.toBeNull();
  expect(
    error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
  ).toBe(true);
}

async function noSubjectClient(): Promise<SupabaseClient> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({
    aud: "authenticated",
    role: "authenticated",
    iss: `${LOCAL_SUPABASE_URL}/auth/v1`,
    iat: now,
    exp: now + 3600,
  })
    .setProtectedHeader({ alg: "HS256" })
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET!));
  return clientAs(jwt);
}

function anonClient(): SupabaseClient {
  return createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function insertOrThrow(client: SupabaseClient, table: string, rows: Record<string, unknown> | Record<string, unknown>[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[operation_agent_runs] fixture insert failed on ${table}: ${error.message}`);
}

async function setPlugin(orgId: string, enabled: boolean): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: orgId, plugin_name: "operations", version: "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[operation_agent_runs] mgm_plugins: ${error.message}`);
}

interface ReserveOver {
  _harness_id?: string | null;
  _harness_version?: string | null;
  _model_config_id?: string | null;
}

function reserve(who: SupabaseClient, operationId: string | null, over: ReserveOver = {}) {
  return who.rpc("fn_operation_agent_run_reserve", {
    _operation_id: operationId,
    _harness_id: "mgm-assist",
    _harness_version: "1.0.0",
    _model_config_id: "claude-sonnet-5-5",
    ...over,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

interface Figures {
  _status?: string | null;
  _steps?: number | null;
  _tool_calls?: number | null;
  _input_tokens?: number | null;
  _output_tokens?: number | null;
  _cost_micro?: number | null;
  _latency_ms?: number | null;
  _trace?: unknown;
}

function finish(who: SupabaseClient, runId: string | null, over: Figures = {}) {
  return who.rpc("fn_operation_agent_run_finish", {
    _run_id: runId,
    _status: "completed",
    _steps: 3,
    _tool_calls: 2,
    _input_tokens: 1200,
    _output_tokens: 300,
    _cost_micro: 4500,
    _latency_ms: 21000,
    _trace: [],
    ...over,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

/** Reserves a run of a fresh operation of A as manager A, or throws. */
async function reserveA(who: TestUser = managerA): Promise<OperationAgentRun> {
  const { data, error } = await reserve(who.client, freshA());
  if (error || !data) throw new Error(`[operation_agent_runs] reserve failed: ${error?.message}`);
  return data as OperationAgentRun;
}

function runRow(id: string): OperationAgentRun | undefined {
  return ownerRows<OperationAgentRun>(`SELECT * FROM public.operation_agent_runs WHERE id = '${id}'`)[0];
}

const EV = "0123abcd-0123-4abc-8abc-0123456789ab";
const pointer = (tokenLength: number) => `${EV}#/items/${"a".repeat(tokenLength)}`;

/** Every kind of event of src/lib/assistant/harness/trace.ts. */
const ALL_KINDS = [
  { kind: "step_start", step: 1 },
  { kind: "tool_call", step: 1, tool: "read_site_day", evidence: [EV, `${EV}#/items/series/soc`] },
  { kind: "tool_refused", step: 2, reason: "unknown_tool" },
  { kind: "tool_refused", step: 2, reason: "arguments_not_accepted" },
  { kind: "read_refused", step: 2, tool: "read_site_day", code: "not_listed" },
  { kind: "budget_stop", step: 13, budget: "model_calls" },
  { kind: "aborted", step: 3 },
  { kind: "gate_denied", step: 3 },
  { kind: "adapter_failed", step: 3 },
  { kind: "proposal_invalid", step: 3 },
  { kind: "proposed_result", step: 3 },
];

function traceOf(pointers: string[]) {
  return [{ kind: "tool_call", step: 1, tool: "read_site_day", evidence: pointers }];
}

function textSize(trace: unknown): number {
  return ownerRows<{ n: number }>(`SELECT octet_length($j$${JSON.stringify(trace)}$j$::jsonb::text) AS n`)[0].n;
}

/** A trace whose stored jsonb text is exactly `target` bytes (tokens of 2 to 63 characters adjust the last pointer). */
function traceOfSize(target: number): unknown {
  let n = Math.floor((target - 100) / 112);
  let last = 64;
  for (let attempt = 0; attempt < 12; attempt++) {
    const pointers = [...Array(n - 1).fill(pointer(64)), pointer(last)];
    const size = textSize(traceOf(pointers));
    const diff = target - size;
    if (diff === 0 && last >= 2 && last <= 63) return traceOf(pointers);
    const adjusted = last + diff;
    if (adjusted >= 2 && adjusted <= 63) last = adjusted;
    else if (diff > 0) {
      n += 1;
      last = 2;
    } else {
      n -= 1;
      last = 63;
    }
  }
  throw new Error(`[operation_agent_runs] could not build a trace of ${target} bytes`);
}

const COLUMNS = [
  "id",
  "operation_id",
  "microgrid_id",
  "org_id",
  "harness_id",
  "harness_version",
  "model_config_id",
  "status",
  "steps",
  "tool_calls",
  "input_tokens",
  "output_tokens",
  "cost_micro",
  "latency_ms",
  "started_at",
  "ended_at",
  "started_by",
  "trace",
];

const todayInZone = () => dayKeyInZone(Date.now(), ZONE);
const yesterday = () => addDaysToDateKey(todayInZone(), -1);

async function cleanupFixtures(): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc.from("mgm_plugins").delete().in("org_id", [F.orgA, F.orgB, F.orgC]);
  if (error) throw new Error(`[operation_agent_runs] cleanup failed: ${error.message}`);
  await cleanupTestData({ orgIds: [F.orgA, F.orgB, F.orgC], userEmails: Object.values(EMAIL) });
}

desc("20261130120000_operation_agent_runs.sql", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: F.orgA, name: "Agent Runs Org A" },
      { id: F.orgB, name: "Agent Runs Org B" },
      { id: F.orgC, name: "Agent Runs Org C" },
    ]);
    await insertOrThrow(svc, "communities", [
      { id: F.communityA, org_id: F.orgA, name: "AR Comm A" },
      { id: F.communityB, org_id: F.orgB, name: "AR Comm B" },
      { id: F.communityC, org_id: F.orgC, name: "AR Comm C" },
    ]);
    await insertOrThrow(svc, "microgrids", [
      { id: F.mgA, community_id: F.communityA, name: "AR MG A", currency: "UGX", timezone: ZONE },
      { id: F.mgCascade, community_id: F.communityA, name: "AR MG cascade", currency: "UGX", timezone: ZONE },
      { id: F.mgRetention, community_id: F.communityA, name: "AR MG retention", currency: "UGX", timezone: ZONE },
      { id: F.mgB, community_id: F.communityB, name: "AR MG B", currency: "UGX", timezone: ZONE },
      { id: F.mgC, community_id: F.communityC, name: "AR MG C", currency: "UGX", timezone: ZONE },
    ]);
    await insertOrThrow(svc, "tenants", {
      id: F.tenantA,
      microgrid_id: F.mgA,
      display_name: "AR Tenant",
      primary_phone: "+256700000031",
    });

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: F.orgB });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: F.tenantA });
    noRole = await createTestUser({ email: EMAIL.noRole, role: null });

    await setPlugin(F.orgA, true);
    await setPlugin(F.orgB, true);
    await setPlugin(F.orgC, true);

    // 40 running operations of A and one cancelled, 3 of B, 80 of C.
    ownerRun(
      `INSERT INTO public.operations (id, microgrid_id, org_id, window_date, window_tz, window_zone, status, ended_at)
       SELECT ('a39a0000-0000-4000-9000-' || o.k || lpad(n::text, 11, '0'))::uuid, o.mg::uuid, o.org::uuid,
              DATE '2026-01-01', '${ZONE}', 'microgrid',
              CASE WHEN o.k = 'a' AND n = ${A_CANCELLED} THEN 'cancelled' ELSE 'running' END::public.operation_status,
              CASE WHEN o.k = 'a' AND n = ${A_CANCELLED} THEN now() END
         FROM (VALUES ('a', '${F.mgA}', '${F.orgA}', ${A_COUNT + 1}),
                      ('b', '${F.mgB}', '${F.orgB}', 3),
                      ('c', '${F.mgC}', '${F.orgC}', ${C_COUNT})) AS o(k, mg, org, total),
              LATERAL generate_series(1, o.total) AS n`,
    );
  }, 180_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── Definitions and privileges ─────────────────────────────────────────

  it("the table has row security on (not forced) and one FOR SELECT policy through user_can_access_microgrid", () => {
    const table = ownerRows<{ rls: boolean; forced: boolean }>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class WHERE oid = 'public.operation_agent_runs'::regclass`,
    );
    expect(table).toEqual([{ rls: true, forced: false }]);
    const policies = ownerRows<{ cmd: string; roles: string; permissive: string; qual: string; with_check: string | null }>(
      `SELECT cmd, roles::text AS roles, permissive, qual, with_check FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'operation_agent_runs'`,
    );
    expect(policies).toEqual([
      { cmd: "SELECT", roles: "{authenticated}", permissive: "PERMISSIVE", qual: "user_can_access_microgrid(microgrid_id)", with_check: null },
    ]);
  });

  it("authenticated and service_role hold SELECT alone; anon and mgm_agent hold nothing; no column grant reopens a write", () => {
    const privileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"];
    const rows = ownerRows<{ role: string; privilege: string; held: boolean }>(
      `SELECT r AS role, p AS privilege, has_table_privilege(r, 'public.operation_agent_runs', p) AS held
         FROM unnest(ARRAY['authenticated', 'service_role', 'anon', 'mgm_agent']) AS r,
              unnest(ARRAY[${privileges.map((p) => `'${p}'`).join(", ")}]) AS p`,
    );
    expect(rows).toHaveLength(4 * privileges.length);
    for (const row of rows) {
      const expected = row.privilege === "SELECT" && (row.role === "authenticated" || row.role === "service_role");
      expect(row.held, `${row.role} ${row.privilege}`).toBe(expected);
    }
    const columns = ownerRows<{ any: boolean }>(
      `SELECT bool_or(has_any_column_privilege(r, 'public.operation_agent_runs', 'INSERT, UPDATE, REFERENCES')) AS any
         FROM unnest(ARRAY['authenticated', 'service_role', 'anon', 'mgm_agent']) AS r`,
    );
    expect(columns).toEqual([{ any: false }]);
    const agentColumns = ownerRows<{ any: boolean }>(
      `SELECT has_any_column_privilege('mgm_agent', 'public.operation_agent_runs', 'SELECT') AS any`,
    );
    expect(agentColumns).toEqual([{ any: false }]);
  });

  it("the write functions are SECURITY DEFINER, owned by postgres, pinned, and executable by authenticated alone; the guard and the shape check by no API role", () => {
    const rows = ownerRows<{
      fn: string;
      definer: boolean;
      owner: string;
      config: string;
      authenticated: boolean;
      anon: boolean;
      service_role: boolean;
      mgm_agent: boolean;
      public_grants: number;
    }>(
      `SELECT p.proname AS fn, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS config,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              has_function_privilege('mgm_agent', p.oid, 'EXECUTE') AS mgm_agent,
              (SELECT count(*)::int FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_grants
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('fn_operation_agent_run_reserve', 'fn_operation_agent_run_finish',
                            'fn_operation_agent_runs_guard_update', 'fn_operation_agent_run_trace_shape_error')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.fn)).toEqual([
      "fn_operation_agent_run_finish",
      "fn_operation_agent_run_reserve",
      "fn_operation_agent_run_trace_shape_error",
      "fn_operation_agent_runs_guard_update",
    ]);
    const [finishFn, reserveFn, shapeFn, guardFn] = rows;
    for (const row of [finishFn, reserveFn]) {
      expect(row, row.fn).toMatchObject({
        definer: true,
        owner: "postgres",
        authenticated: true,
        anon: false,
        service_role: false,
        mgm_agent: false,
        public_grants: 0,
      });
      expect(row.config).toContain("search_path=public, pg_temp");
      expect(row.config).toContain("lock_timeout=15s");
    }
    for (const row of [shapeFn, guardFn]) {
      expect(row, row.fn).toMatchObject({
        definer: false,
        authenticated: false,
        anon: false,
        service_role: false,
        mgm_agent: false,
        public_grants: 0,
      });
    }
    const triggers = ownerRows<{ name: string; enabled: string; before: boolean; update: boolean; row: boolean }>(
      `SELECT t.tgname AS name, t.tgenabled::text AS enabled, (t.tgtype & 2 = 2) AS before,
              (t.tgtype & 16 = 16) AS update, (t.tgtype & 1 = 1) AS row
         FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgrelid = 'public.operation_agent_runs'::regclass`,
    );
    expect(triggers).toEqual([{ name: "trg_operation_agent_runs_guard_update", enabled: "O", before: true, update: true, row: true }]);
    expect(
      ownerRows(`SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'operation_agent_runs'`),
    ).toEqual([]);
  });

  // A new column goes into the guard's enumeration in a new migration and into
  // this pin, and into the mgm_agent column-grant decision (#274).
  it("pins the columns, and the guard's body compares every one", () => {
    const columns = ownerRows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'operation_agent_runs' ORDER BY ordinal_position`,
    ).map((r) => r.column_name);
    expect(columns).toEqual(COLUMNS);
    const def = ownerRows<{ def: string }>(`SELECT pg_get_functiondef('public.fn_operation_agent_runs_guard_update'::regproc) AS def`)[0].def;
    for (const column of COLUMNS.filter((c) => c !== "status")) {
      expect(def, `the guard misses ${column}`).toContain(`NEW.${column} IS DISTINCT FROM OLD.${column}`);
    }
    expect(def).toContain("NEW.status IS NOT DISTINCT FROM OLD.status");
  });

  it("the write functions' arguments carry no actor, organization or time", () => {
    const rows = ownerRows<{ fn: string; args: string }>(
      `SELECT proname AS fn, proargnames::text AS args FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace AND proname IN ('fn_operation_agent_run_reserve', 'fn_operation_agent_run_finish') ORDER BY 1`,
    );
    expect(rows).toEqual([
      {
        fn: "fn_operation_agent_run_finish",
        args: "{_run_id,_status,_steps,_tool_calls,_input_tokens,_output_tokens,_cost_micro,_latency_ms,_trace}",
      },
      { fn: "fn_operation_agent_run_reserve", args: "{_operation_id,_harness_id,_harness_version,_model_config_id}" },
    ]);
  });

  // ── The table's constraints and the guard, as the owner ────────────────

  it("the CHECK constraints, the unique run and the foreign key hold at and one over their bounds", () => {
    const long = (n: number) => `'${"a".repeat(n)}'`;
    const done = (extra: Record<string, string | number>) => insertRun({ ...FINISHED, ...extra });
    const r = ownerCases([
      { name: "steps_12", sql: done({ steps: 12 }) },
      { name: "steps_13", sql: done({ steps: 13 }) },
      { name: "steps_neg", sql: done({ steps: -1 }) },
      { name: "calls_8", sql: done({ tool_calls: 8 }) },
      { name: "calls_9", sql: done({ tool_calls: 9 }) },
      { name: "in_max", sql: done({ input_tokens: 1000000000, output_tokens: 1000000000 }) },
      { name: "in_over", sql: done({ input_tokens: 1000000001 }) },
      { name: "out_over", sql: done({ output_tokens: 1000000001 }) },
      { name: "cost_max", sql: done({ cost_micro: 1000000000 }) },
      { name: "cost_over", sql: done({ cost_micro: 1000000001 }) },
      { name: "latency_max", sql: done({ latency_ms: 300000 }) },
      { name: "latency_over", sql: done({ latency_ms: 300001 }) },
      { name: "running_with_end", sql: insertRun({ ended_at: "now()" }) },
      { name: "done_without_end", sql: insertRun({ status: "'completed'" }) },
      { name: "end_before_start", sql: insertRun({ status: "'completed'", ended_at: "now() - interval '1 minute'" }) },
      { name: "running_with_figures", sql: insertRun({ steps: 1 }) },
      { name: "running_with_trace", sql: insertRun({ trace: `'[{"kind":"aborted","step":1}]'::jsonb` }) },
      { name: "expired_with_figures", sql: insertRun({ status: "'expired'", ended_at: "now()", cost_micro: 1 }) },
      { name: "trace_object", sql: done({ trace: "'{}'::jsonb" }) },
      { name: "trace_32", sql: done({ trace: `(SELECT jsonb_agg('{"kind":"aborted","step":1}'::jsonb) FROM generate_series(1, 32))` }) },
      { name: "trace_33", sql: done({ trace: `(SELECT jsonb_agg('{"kind":"aborted","step":1}'::jsonb) FROM generate_series(1, 33))` }) },
      { name: "harness_bad", sql: insertRun({}, { harness_id: "'Bad Id'" }) },
      { name: "harness_64", sql: insertRun({}, { harness_id: long(64) }) },
      { name: "harness_65", sql: insertRun({}, { harness_id: long(65) }) },
      { name: "version_no_digit", sql: insertRun({}, { harness_version: "'abc'" }) },
      { name: "version_prose", sql: insertRun({}, { harness_version: "'version 1'" }) },
      { name: "version_ok", sql: insertRun({}, { harness_version: "'v1.2-rc3'" }) },
      { name: "model_upper", sql: insertRun({}, { model_config_id: "'Claude'" }) },
      { name: "model_space", sql: insertRun({}, { model_config_id: "'claude sonnet'" }) },
      { name: "model_provider_form", sql: insertRun({}, { model_config_id: "'anthropic/claude-sonnet-5-5:v1'" }) },
      { name: "second_run", run: "running", sql: insertRun() },
      { name: "wrong_microgrid", sql: insertRun({}, { microgrid_id: `'${F.mgB}'`, org_id: `'${F.orgB}'` }) },
    ]);
    for (const name of ["steps_12", "calls_8", "in_max", "cost_max", "latency_max", "trace_32", "harness_64", "version_ok", "model_provider_form"]) {
      expect(r[name].ok, name).toBe(true);
    }
    expectConstraint(r.steps_13, "operation_agent_runs_steps_bounded");
    expectConstraint(r.steps_neg, "operation_agent_runs_steps_bounded");
    expectConstraint(r.calls_9, "operation_agent_runs_tool_calls_bounded");
    expectConstraint(r.in_over, "operation_agent_runs_tokens_bounded");
    expectConstraint(r.out_over, "operation_agent_runs_tokens_bounded");
    expectConstraint(r.cost_over, "operation_agent_runs_cost_bounded");
    expectConstraint(r.latency_over, "operation_agent_runs_latency_bounded");
    expectConstraint(r.running_with_end, "operation_agent_runs_ended_when_not_running");
    expectConstraint(r.done_without_end, "operation_agent_runs_ended_when_not_running");
    expectConstraint(r.end_before_start, "operation_agent_runs_ended_after_started");
    expectConstraint(r.running_with_figures, "operation_agent_runs_unfinished_has_no_figures");
    expectConstraint(r.running_with_trace, "operation_agent_runs_unfinished_has_no_figures");
    expectConstraint(r.expired_with_figures, "operation_agent_runs_unfinished_has_no_figures");
    expectConstraint(r.trace_object, "operation_agent_runs_trace_is_array");
    expectConstraint(r.trace_33, "operation_agent_runs_trace_events_bounded");
    expectConstraint(r.harness_bad, "operation_agent_runs_harness_id_token");
    expectConstraint(r.harness_65, "operation_agent_runs_harness_id_token");
    expectConstraint(r.version_no_digit, "operation_agent_runs_harness_version_token");
    expectConstraint(r.version_prose, "operation_agent_runs_harness_version_token");
    expectConstraint(r.model_upper, "operation_agent_runs_model_config_id_token");
    expectConstraint(r.model_space, "operation_agent_runs_model_config_id_token");
    expect(r.second_run).toMatchObject({ ok: false, sqlstate: "23505", constraint: "operation_agent_runs_one_per_operation" });
    // The composite key means no row names another microgrid or organization than its operation's.
    expect(r.wrong_microgrid).toMatchObject({ ok: false, sqlstate: "23503", constraint: "operation_agent_runs_operation_fk" });
  });

  it("the guard keeps a run's identity, allows the one change out of running, and refuses the rest, whoever writes", () => {
    const r = ownerCases([
      { name: "id", run: "running", sql: `UPDATE public.operation_agent_runs SET id = gen_random_uuid() WHERE id = '{run}'` },
      { name: "operation", run: "running", sql: `UPDATE public.operation_agent_runs SET operation_id = gen_random_uuid() WHERE id = '{run}'` },
      { name: "microgrid", run: "running", sql: `UPDATE public.operation_agent_runs SET microgrid_id = '${F.mgB}' WHERE id = '{run}'` },
      { name: "org", run: "running", sql: `UPDATE public.operation_agent_runs SET org_id = '${F.orgB}' WHERE id = '{run}'` },
      { name: "harness", run: "running", sql: `UPDATE public.operation_agent_runs SET harness_id = 'other' WHERE id = '{run}'` },
      { name: "version", run: "running", sql: `UPDATE public.operation_agent_runs SET harness_version = '2.0' WHERE id = '{run}'` },
      { name: "model", run: "running", sql: `UPDATE public.operation_agent_runs SET model_config_id = 'other' WHERE id = '{run}'` },
      { name: "start", run: "running", sql: `UPDATE public.operation_agent_runs SET started_at = now() - interval '1 hour' WHERE id = '{run}'` },
      { name: "starter_changed", run: "running", sql: `UPDATE public.operation_agent_runs SET started_by = '{user}' WHERE id = '{run}'` },
      { name: "starter_nulled", run: "running", startedBy: true, sql: `UPDATE public.operation_agent_runs SET started_by = NULL WHERE id = '{run}'` },
      { name: "no_op_resend", run: "completed", sql: `UPDATE public.operation_agent_runs SET steps = steps, trace = trace, status = status WHERE id = '{run}'` },
      { name: "running_to_completed", run: "running", sql: `UPDATE public.operation_agent_runs SET status = 'completed', steps = 2, ended_at = now() WHERE id = '{run}'` },
      { name: "running_to_expired", run: "running", sql: `UPDATE public.operation_agent_runs SET status = 'expired', ended_at = now() WHERE id = '{run}'` },
      { name: "figures_after", run: "completed", sql: `UPDATE public.operation_agent_runs SET steps = 2 WHERE id = '{run}'` },
      { name: "trace_after", run: "completed", sql: `UPDATE public.operation_agent_runs SET trace = '[{"kind":"aborted","step":1}]' WHERE id = '{run}'` },
      { name: "end_after", run: "completed", sql: `UPDATE public.operation_agent_runs SET ended_at = now() + interval '1 minute' WHERE id = '{run}'` },
      { name: "completed_to_error", run: "completed", sql: `UPDATE public.operation_agent_runs SET status = 'error' WHERE id = '{run}'` },
      { name: "completed_to_running", run: "completed", sql: `UPDATE public.operation_agent_runs SET status = 'running', ended_at = NULL WHERE id = '{run}'` },
      { name: "expired_to_completed", run: "expired", sql: `UPDATE public.operation_agent_runs SET status = 'completed' WHERE id = '{run}'` },
      { name: "delete", run: "completed", sql: `DELETE FROM public.operation_agent_runs WHERE id = '{run}'` },
    ]);
    for (const name of ["id", "operation", "microgrid", "org", "harness", "version", "model", "start", "starter_changed", "figures_after", "trace_after", "end_after"]) {
      expectGuard(r[name], "operation_agent_run_immutable");
    }
    for (const name of ["completed_to_error", "completed_to_running", "expired_to_completed"]) {
      expectGuard(r[name], "operation_agent_run_transition_refused");
    }
    for (const name of ["starter_nulled", "no_op_resend", "running_to_completed", "running_to_expired", "delete"]) {
      expect(r[name], name).toMatchObject({ ok: true });
    }
  });

  // ── Direct writes refused; who reads what ──────────────────────────────

  it("no API role writes the table directly, and none calls the write functions but a signed-in person", async () => {
    const run = await reserveA();
    const svc = await serviceClient();
    for (const [who, client] of [
      ["manager", managerA.client],
      ["service role", svc],
      ["anon", anonClient()],
    ] as const) {
      const insert = await client.from("operation_agent_runs").insert({
        operation_id: run.operation_id,
        microgrid_id: run.microgrid_id,
        org_id: run.org_id,
        harness_id: "h",
        harness_version: "1.0",
        model_config_id: "m",
      });
      const update = await client.from("operation_agent_runs").update({ steps: 1 }).eq("id", run.id).select("id");
      const remove = await client.from("operation_agent_runs").delete().eq("id", run.id).select("id");
      for (const error of [insert.error, update.error, remove.error]) {
        expect(error?.code, who).toBe("42501");
      }
    }
    expect(runRow(run.id)).toMatchObject({ status: "running", steps: 0 });

    for (const [who, client] of [
      ["service role", svc],
      ["anon", anonClient()],
    ] as const) {
      const reserved = await reserve(client, freshA());
      expectApiRoleRefused(reserved.error);
      const finished = await finish(client, run.id);
      expectApiRoleRefused(finished.error);
      expect(runRow(run.id)?.status, who).toBe("running");
    }
    const anon = await anonClient().from("operation_agent_runs").select("id");
    expect(anon.error === null ? anon.data : []).toEqual([]);
  });

  it("staff read the runs of their own organizations; other organizations' staff, a tenant and a person with no role read none", async () => {
    const run = await reserveA();
    const read = async (who: TestUser) => {
      const { data, error } = await who.client.from("operation_agent_runs").select("id").eq("id", run.id);
      expect(error).toBeNull();
      return data ?? [];
    };
    expect(await read(managerA)).toHaveLength(1);
    expect(await read(superAdmin)).toHaveLength(1);
    expect(await read(managerB)).toEqual([]);
    expect(await read(tenantUser)).toEqual([]);
    expect(await read(noRole)).toEqual([]);
    const own = await managerA.client.from("operation_agent_runs").select("started_by, status").eq("id", run.id);
    expect(own.data).toEqual([{ started_by: managerA.userId, status: "running" }]);
  });

  // ── reserve ────────────────────────────────────────────────────────────

  it("reserve inserts the running reservation: the operation's own microgrid and organization, the caller as starter, no figures", async () => {
    const operationId = freshA();
    const { data, error } = await reserve(managerA.client, operationId);
    expect(error).toBeNull();
    const run = data as OperationAgentRun;
    expect(run).toMatchObject({
      operation_id: operationId,
      microgrid_id: F.mgA,
      org_id: F.orgA,
      harness_id: "mgm-assist",
      harness_version: "1.0.0",
      model_config_id: "claude-sonnet-5-5",
      status: "running",
      steps: 0,
      tool_calls: 0,
      input_tokens: 0,
      output_tokens: 0,
      cost_micro: 0,
      latency_ms: 0,
      ended_at: null,
      started_by: managerA.userId,
      trace: [],
    });
    expect(run.id).toMatch(/^[0-9a-f-]{36}$/);
    // A super admin reserves on any organization's operation.
    const sa = await reserve(superAdmin.client, freshA());
    expect(sa.error).toBeNull();
    expect((sa.data as OperationAgentRun).started_by).toBe(superAdmin.userId);
  });

  it("reserve refuses in order: sign-in, arguments, access before the plugin, the plugin, the state, the one run", async () => {
    const op = freshA();

    expectRefusal((await reserve(await noSubjectClient(), op)).error, "42501", "operations_unauthenticated");

    for (const bad of [
      { _harness_id: null },
      { _harness_version: null },
      { _model_config_id: null },
      { _harness_id: "Mgm Assist" },
      { _harness_id: "a".repeat(65) },
      { _harness_version: "no digits here" },
      { _model_config_id: "claude sonnet" },
    ]) {
      expectRefusal((await reserve(managerA.client, op, bad)).error, "22023", "operation_request_invalid");
    }
    expectRefusal((await reserve(managerA.client, null)).error, "22023", "operation_request_invalid");

    // No access, whether the operation exists or not, and with the plugin off.
    await setPlugin(F.orgA, false);
    try {
      for (const who of [managerB, tenantUser, noRole]) {
        expectRefusal((await reserve(who.client, op)).error, "42501", "operations_forbidden");
      }
      expectRefusal((await reserve(managerB.client, "a39a0000-0000-4000-9000-ffffffffffff")).error, "42501", "operations_forbidden");
      expectRefusal((await reserve(managerA.client, op)).error, "55000", "operations_disabled");
    } finally {
      await setPlugin(F.orgA, true);
    }
    expect(ownerRows(`SELECT 1 FROM public.operation_agent_runs WHERE operation_id = '${op}'`)).toEqual([]);

    // An ended operation.
    expectRefusal((await reserve(managerA.client, opId("a", A_CANCELLED))).error, "55000", "operation_not_running");
    const ended = freshA();
    const cancelled = await managerA.client.rpc("fn_operation_transition", { _operation_id: ended, _to: "cancelled", _failure_code: null });
    expect(cancelled.error).toBeNull();
    expectRefusal((await reserve(managerA.client, ended)).error, "55000", "operation_not_running");

    // The one run.
    expect((await reserve(managerA.client, op)).error).toBeNull();
    expectRefusal((await reserve(managerA.client, op)).error, "55000", "agent_run_exists");
    expectRefusal((await reserve(superAdmin.client, op)).error, "55000", "agent_run_exists");
    expect(ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.operation_agent_runs WHERE operation_id = '${op}'`)).toEqual([{ n: 1 }]);
  });

  it("parallel reserves of one operation make exactly one run", async () => {
    const op = opId("c", 1);
    const results = await Promise.all(Array.from({ length: 8 }, () => reserve(superAdmin.client, op)));
    expect(results.filter((r) => r.error === null)).toHaveLength(1);
    for (const r of results.filter((x) => x.error !== null)) expectRefusal(r.error, "55000", "agent_run_exists");
    expect(ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.operation_agent_runs WHERE operation_id = '${op}'`)).toEqual([{ n: 1 }]);
  });

  it("parallel reserves across an organization's operations never pass the 24-hour cap of 50", async () => {
    // 40 runs already there (operations 10 to 49 of C), plus the one of the last test: 41 in all.
    ownerRun(
      `INSERT INTO public.operation_agent_runs (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id)
       SELECT ('a39a0000-0000-4000-9000-c' || lpad(n::text, 11, '0'))::uuid, '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm'
         FROM generate_series(10, 49) AS n`,
    );
    const operations = Array.from({ length: 16 }, (_, i) => opId("c", 50 + i));
    const results = await Promise.all(operations.map((op) => reserve(superAdmin.client, op)));
    const ok = results.filter((r) => r.error === null);
    expect(ok).toHaveLength(9);
    for (const r of results.filter((x) => x.error !== null)) expectRefusal(r.error, "54000", "agent_run_cap_reached");
    expect(
      ownerRows<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.operation_agent_runs WHERE org_id = '${F.orgC}' AND status <> 'expired'`,
      ),
    ).toEqual([{ n: 50 }]);
    // At the cap, one more is refused, and another organization is not affected.
    expectRefusal((await reserve(superAdmin.client, opId("c", 70))).error, "54000", "agent_run_cap_reached");
    expect((await reserve(superAdmin.client, opId("b", 1))).error).toBeNull();
  });

  it("stale reservations expire when a reserve succeeds, and an expired run still holds its operation", async () => {
    // 10 stale reservations (operations 1 to 10 of C, ten minutes old), 10 just inside the margin
    // (operations 11 to 20, nine minutes 50 seconds old: still alive, so a margin shorter than ten
    // minutes fails here) and 20 fresh ones.
    ownerBlock(
      `DELETE FROM public.operation_agent_runs WHERE org_id = '${F.orgC}';
       INSERT INTO public.operation_agent_runs
         (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, started_at)
       SELECT ('a39a0000-0000-4000-9000-c' || lpad(n::text, 11, '0'))::uuid, '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm',
              CASE WHEN n <= 10 THEN now() - interval '10 minutes 1 second'
                   WHEN n <= 20 THEN now() - interval '9 minutes 50 seconds'
                   ELSE now() END
         FROM generate_series(1, 40) AS n`,
    );
    const before = ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.operation_agent_runs WHERE org_id = '${F.orgC}' AND status = 'running'`);
    expect(before).toEqual([{ n: 40 }]);

    const { data, error } = await reserve(superAdmin.client, opId("c", 51));
    expect(error).toBeNull();
    expect((data as OperationAgentRun).status).toBe("running");
    const stale = ownerRows<OperationAgentRun>(
      `SELECT * FROM public.operation_agent_runs WHERE org_id = '${F.orgC}' AND status = 'expired' ORDER BY operation_id`,
    );
    expect(stale).toHaveLength(10);
    // The ones inside the margin were not swept.
    expect(
      ownerRows<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.operation_agent_runs WHERE org_id = '${F.orgC}' AND status = 'running' AND started_at < now() - interval '9 minutes'`,
      ),
    ).toEqual([{ n: 10 }]);
    for (const row of stale) {
      expect(row).toMatchObject({ steps: 0, tool_calls: 0, input_tokens: 0, output_tokens: 0, cost_micro: 0, latency_ms: 0, trace: [] });
      expect(row.ended_at).not.toBeNull();
    }
    // An expired run still occupies the operation's one run, so no silent retry.
    expectRefusal((await reserve(superAdmin.client, opId("c", 1))).error, "55000", "agent_run_exists");
    // 41 runs are there, the 10 expired among them: 9 more make 50, and the next is refused.
    ownerRun(
      `INSERT INTO public.operation_agent_runs
         (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, status, ended_at)
       SELECT ('a39a0000-0000-4000-9000-c' || lpad(n::text, 11, '0'))::uuid, '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm', 'completed', now()
         FROM generate_series(41, 49) AS n`,
    );
    expectRefusal((await reserve(superAdmin.client, opId("c", 52))).error, "54000", "agent_run_cap_reached");
  });

  it("expired runs count toward the 24-hour cap, so a looping failure meets it", async () => {
    ownerBlock(
      `DELETE FROM public.operation_agent_runs WHERE org_id = '${F.orgC}';
       INSERT INTO public.operation_agent_runs
         (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, status, started_at, ended_at)
       SELECT ('a39a0000-0000-4000-9000-c' || lpad(n::text, 11, '0'))::uuid, '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm',
              'expired', now() - interval '2 hours', now() - interval '1 hour 50 minutes'
         FROM generate_series(1, 50) AS n`,
    );
    expectRefusal((await reserve(superAdmin.client, opId("c", 53))).error, "54000", "agent_run_cap_reached");
    // Reservations that are stale but not yet swept count the same.
    ownerBlock(
      `DELETE FROM public.operation_agent_runs WHERE org_id = '${F.orgC}';
       INSERT INTO public.operation_agent_runs
         (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, started_at)
       SELECT ('a39a0000-0000-4000-9000-c' || lpad(n::text, 11, '0'))::uuid, '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm',
              now() - interval '11 minutes'
         FROM generate_series(1, 50) AS n`,
    );
    expectRefusal((await reserve(superAdmin.client, opId("c", 54))).error, "54000", "agent_run_cap_reached");
    // Once they started more than 24 hours ago they stop counting.
    ownerBlock(
      `DELETE FROM public.operation_agent_runs WHERE org_id = '${F.orgC}';
       INSERT INTO public.operation_agent_runs
         (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, status, started_at, ended_at)
       SELECT ('a39a0000-0000-4000-9000-c' || lpad(n::text, 11, '0'))::uuid, '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm',
              'expired', now() - interval '25 hours', now() - interval '24 hours 50 minutes'
         FROM generate_series(1, 50) AS n`,
    );
    expect((await reserve(superAdmin.client, opId("c", 55))).error).toBeNull();
  });

  it("an expiry a refused reserve began is rolled back, and finish still refuses the stale run", async () => {
    ownerBlock(
      `DELETE FROM public.operation_agent_runs WHERE org_id = '${F.orgC}';
       INSERT INTO public.operation_agent_runs
         (id, operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, started_at)
       VALUES ('a39a0000-0000-4000-a000-000000000001', '${opId("c", 60)}', '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm', now() - interval '11 minutes'),
              ('a39a0000-0000-4000-a000-000000000002', '${opId("c", 61)}', '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm', now() - interval '11 minutes')`,
    );
    expectRefusal((await reserve(superAdmin.client, opId("c", 60))).error, "55000", "agent_run_exists");
    const staleId = "a39a0000-0000-4000-a000-000000000002";
    expect(runRow(staleId)?.status).toBe("running");
    // A late finish is refused whether or not the sweep has written the expiry.
    expectRefusal((await finish(superAdmin.client, staleId)).error, "55000", "agent_run_not_running");
    expect(runRow(staleId)?.status).toBe("running");
    // A reserve that succeeds writes it.
    expect((await reserve(superAdmin.client, opId("c", 62))).error).toBeNull();
    expect(runRow(staleId)).toMatchObject({ status: "expired" });
    expectRefusal((await finish(superAdmin.client, staleId)).error, "55000", "agent_run_not_running");
  });

  it("runs that started more than 24 hours ago do not count toward the cap", async () => {
    ownerBlock(
      `DELETE FROM public.operation_agent_runs WHERE org_id = '${F.orgC}';
       INSERT INTO public.operation_agent_runs
         (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, status, started_at, ended_at)
       SELECT ('a39a0000-0000-4000-9000-c' || lpad(n::text, 11, '0'))::uuid, '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm',
              'completed', now() - interval '25 hours', now() - interval '24 hours 59 minutes'
         FROM generate_series(1, 50) AS n`,
    );
    expect((await reserve(superAdmin.client, opId("c", 71))).error).toBeNull();
  });

  it("runs that started less than 24 hours ago count toward the cap, however long ago they ended", async () => {
    ownerBlock(
      `DELETE FROM public.operation_agent_runs WHERE org_id = '${F.orgC}';
       INSERT INTO public.operation_agent_runs
         (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, status, started_at, ended_at)
       SELECT ('a39a0000-0000-4000-9000-c' || lpad(n::text, 11, '0'))::uuid, '${F.mgC}', '${F.orgC}', 'h', '1.0', 'm',
              'completed', now() - interval '23 hours 50 minutes', now() - interval '23 hours 49 minutes'
         FROM generate_series(1, 50) AS n`,
    );
    expectRefusal((await reserve(superAdmin.client, opId("c", 72))).error, "54000", "agent_run_cap_reached");
  });

  // ── finish ─────────────────────────────────────────────────────────────

  it("finish writes each terminal status with its figures and trace, and ends the run", async () => {
    for (const status of ["completed", "stopped_budget", "stopped_cancel", "error"] as const) {
      const run = await reserveA();
      const { data, error } = await finish(managerA.client, run.id, {
        _status: status,
        _steps: 4,
        _tool_calls: 3,
        _input_tokens: 5000,
        _output_tokens: 700,
        _cost_micro: 12345,
        _latency_ms: 42000,
        _trace: ALL_KINDS,
      });
      expect(error, status).toBeNull();
      expect(data).toMatchObject({
        id: run.id,
        status,
        steps: 4,
        tool_calls: 3,
        input_tokens: 5000,
        output_tokens: 700,
        cost_micro: 12345,
        latency_ms: 42000,
        trace: ALL_KINDS,
        started_by: managerA.userId,
      });
      expect((data as OperationAgentRun).ended_at).not.toBeNull();
      expect(runRow(run.id)).toMatchObject({ status, trace: ALL_KINDS });
    }
  });

  it("finish refuses in order: sign-in, arguments, access before the plugin, the plugin, the run's state, the starter", async () => {
    const run = await reserveA();

    expectRefusal((await finish(await noSubjectClient(), run.id)).error, "42501", "operations_unauthenticated");
    for (const bad of [{ _status: null }, { _steps: null }, { _tool_calls: null }, { _input_tokens: null }, { _output_tokens: null }, { _cost_micro: null }, { _latency_ms: null }, { _trace: null }]) {
      expectRefusal((await finish(managerA.client, run.id, bad)).error, "22023", "operation_request_invalid");
    }
    expectRefusal((await finish(managerA.client, null)).error, "22023", "operation_request_invalid");

    await setPlugin(F.orgA, false);
    try {
      for (const who of [managerB, tenantUser, noRole]) {
        expectRefusal((await finish(who.client, run.id)).error, "42501", "operations_forbidden");
      }
      expectRefusal((await finish(managerA.client, "a39a0000-0000-4000-9000-ffffffffffff")).error, "42501", "operations_forbidden");
      expectRefusal((await finish(managerA.client, run.id)).error, "55000", "operations_disabled");
    } finally {
      await setPlugin(F.orgA, true);
    }
    expect(runRow(run.id)?.status).toBe("running");

    // Only the person who started the run ends it: another staff member who reaches the microgrid, a
    // super admin included, is answered as for an unknown run and writes nothing, not even a stop.
    for (const who of [superAdmin]) {
      expectRefusal((await finish(who.client, run.id)).error, "42501", "operations_forbidden");
      expectRefusal((await finish(who.client, run.id, { _status: "stopped_cancel", _steps: 0, _tool_calls: 0 })).error, "42501", "operations_forbidden");
    }
    expect(runRow(run.id)).toMatchObject({ status: "running", steps: 0, input_tokens: 0 });
    // A run whose starter's account is gone (started_by NULL) is finished by nobody.
    const orphan = await reserveA();
    ownerRun(`UPDATE public.operation_agent_runs SET started_by = NULL WHERE id = '${orphan.id}'`);
    expectRefusal((await finish(managerA.client, orphan.id)).error, "42501", "operations_forbidden");
    expectRefusal((await finish(superAdmin.client, orphan.id)).error, "42501", "operations_forbidden");

    // Every bound is allowed at its edge, and written as given.
    const edge = await finish(managerA.client, run.id, {
      _status: "stopped_budget",
      _steps: 12,
      _tool_calls: 8,
      _input_tokens: 1000000000,
      _output_tokens: 1000000000,
      _cost_micro: 1000000000,
      _latency_ms: 300000,
    });
    expect(edge.error).toBeNull();
    expect(runRow(run.id)).toMatchObject({ status: "stopped_budget", steps: 12, tool_calls: 8, cost_micro: 1000000000 });

    // An ended run is not finished twice, and that is judged before the starter and the status.
    expectRefusal((await finish(managerA.client, run.id)).error, "55000", "agent_run_not_running");
    expectRefusal((await finish(superAdmin.client, run.id)).error, "55000", "agent_run_not_running");
    expectRefusal((await finish(managerA.client, run.id, { _status: "bogus" })).error, "55000", "agent_run_not_running");
    expect(runRow(run.id)).toMatchObject({ status: "stopped_budget", steps: 12 });
  });

  it("finish records a malformed status or figure as an error with the figures cut to their bounds, and keeps the run", async () => {
    for (const status of ["running", "expired", "bogus", "COMPLETED", ""]) {
      const run = await reserveA();
      const { data, error } = await finish(managerA.client, run.id, { _status: status, _steps: 5, _input_tokens: 900 });
      expect(error, status).toBeNull();
      expect(data, status).toMatchObject({ status: "error", steps: 5, input_tokens: 900, trace: [] });
      expect(runRow(run.id)?.ended_at, status).not.toBeNull();
    }
    const over: [string, Figures, Record<string, number>][] = [
      ["steps", { _steps: 13 }, { steps: 12 }],
      ["steps below", { _steps: -1 }, { steps: 0 }],
      ["tool calls", { _tool_calls: 9 }, { tool_calls: 8 }],
      ["input tokens", { _input_tokens: 1000000001 }, { input_tokens: 1000000000 }],
      ["output tokens", { _output_tokens: -1 }, { output_tokens: 0 }],
      ["cost", { _cost_micro: 1000000001 }, { cost_micro: 1000000000 }],
      ["latency", { _latency_ms: 300001 }, { latency_ms: 300000 }],
    ];
    for (const [label, figures, cut] of over) {
      const run = await reserveA();
      const { data, error } = await finish(managerA.client, run.id, { _status: "completed", ...figures });
      expect(error, label).toBeNull();
      // Recorded as an error, the one out-of-bounds figure cut, the others as sent.
      expect(data, label).toMatchObject({ status: "error", input_tokens: label === "input tokens" ? 1000000000 : 1200, ...cut });
      expect(runRow(run.id)?.status, label).toBe("error");
    }
  });

  it("finish records a run after its operation was cancelled, or ended any other way", async () => {
    const run = await reserveA();
    const cancelled = await managerA.client.rpc("fn_operation_transition", {
      _operation_id: run.operation_id,
      _to: "cancelled",
      _failure_code: null,
    });
    expect(cancelled.error).toBeNull();
    const { data, error } = await finish(managerA.client, run.id, { _status: "stopped_cancel" });
    expect(error).toBeNull();
    expect(data).toMatchObject({ status: "stopped_cancel" });
    expect(ownerRows(`SELECT status FROM public.operations WHERE id = '${run.operation_id}'`)).toEqual([{ status: "cancelled" }]);

    // The operation failing out from under the run (retention's 'expired' is the same kind of end) does not matter either.
    const other = await reserveA();
    ownerRun(
      `UPDATE public.operations SET status = 'failed', failure_code = 'expired', ended_at = now() WHERE id = '${other.operation_id}'`,
    );
    expect((await finish(managerA.client, other.id, { _status: "error" })).error).toBeNull();
  });

  it("finish accepts a reservation just inside the stale margin", async () => {
    const op = freshA();
    ownerRun(
      `INSERT INTO public.operation_agent_runs
         (id, operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, started_at, started_by)
       VALUES ('a39a0000-0000-4000-a000-000000000005', '${op}', '${F.mgA}', '${F.orgA}', 'h', '1.0', 'm', now() - interval '9 minutes 50 seconds', '${managerA.userId}')`,
    );
    expect((await finish(managerA.client, "a39a0000-0000-4000-a000-000000000005")).error).toBeNull();
    expect(runRow("a39a0000-0000-4000-a000-000000000005")?.status).toBe("completed");
  });

  it("finish refuses a stale reservation whether or not it was swept", async () => {
    const op = freshA();
    ownerRun(
      `INSERT INTO public.operation_agent_runs
         (id, operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, started_at)
       VALUES ('a39a0000-0000-4000-a000-000000000003', '${op}', '${F.mgA}', '${F.orgA}', 'h', '1.0', 'm', now() - interval '10 minutes 1 second')`,
    );
    expectRefusal((await finish(managerA.client, "a39a0000-0000-4000-a000-000000000003")).error, "55000", "agent_run_not_running");
    expect(runRow("a39a0000-0000-4000-a000-000000000003")?.status).toBe("running");
  });

  // ── The trace ──────────────────────────────────────────────────────────

  it("the shape check accepts every closed kind and refuses prose, unknown kinds, extra keys and hostile numbers", () => {
    const events = (list: unknown[]) => `$j$${JSON.stringify(list)}$j$::jsonb`;
    const tool = (name: string) => ({ kind: "tool_call", step: 1, tool: name, evidence: [] });
    const cases: [label: string, doc: string, expected: string | null][] = [
      ["all kinds", events(ALL_KINDS), null],
      ["empty", events([]), null],
      ["32 events", events(Array.from({ length: 32 }, () => ({ kind: "aborted", step: 1 }))), null],
      ["33 events", events(Array.from({ length: 33 }, () => ({ kind: "aborted", step: 1 }))), "too_many_events"],
      ["object", `'{}'::jsonb`, "not_an_array"],
      ["string", `'"hello"'::jsonb`, "not_an_array"],
      ["json null", `'null'::jsonb`, "not_an_array"],
      ["event is a number", events([1]), "event_not_object"],
      ["event is a string", events(["the model said hello"]), "event_not_object"],
      ["unknown kind", events([{ kind: "summary", step: 1 }]), "event_kind"],
      ["prose kind", events([{ kind: "the model reasoned that the grid failed", step: 1 }]), "event_kind"],
      ["kind not a string", events([{ kind: 1, step: 1 }]), "event_kind"],
      ["extra free-text key", events([{ kind: "step_start", step: 1, text: "what the model said" }]), "event_keys"],
      ["missing step", events([{ kind: "step_start" }]), "event_keys"],
      ["tool call without evidence", events([{ kind: "tool_call", step: 1, tool: "read_site_day" }]), "event_keys"],
      ["tool call with a result", events([{ ...tool("read_site_day"), result: { rows: [] } }]), "event_keys"],
      ["step 0", events([{ kind: "aborted", step: 0 }]), "event_step"],
      ["step 14", events([{ kind: "aborted", step: 14 }]), "event_step"],
      ["step 13", events([{ kind: "aborted", step: 13 }]), null],
      ["step fraction", events([{ kind: "aborted", step: 1.5 }]), "event_step"],
      ["step as text", events([{ kind: "aborted", step: "1" }]), "event_step"],
      ["step written 1.0", `'[{"kind":"aborted","step":1.0}]'::jsonb`, "event_step"],
      ["step zero with a huge scale", `'[{"kind":"aborted","step":0e-16383}]'::jsonb`, "event_step"],
      ["step with a huge exponent", `'[{"kind":"aborted","step":1e400}]'::jsonb`, "event_step"],
      ["step negative", events([{ kind: "aborted", step: -1 }]), "event_step"],
      ["tool in prose", events([tool("Read the operation")]), "event_tool"],
      ["tool upper case", events([tool("ReadSiteDay")]), "event_tool"],
      ["tool 64 characters", events([tool(`a${"b".repeat(63)}`)]), null],
      ["tool 65 characters", events([tool(`a${"b".repeat(64)}`)]), "event_tool"],
      ["tool not a string", events([{ ...tool("x"), tool: 5 }]), "event_tool"],
      ["evidence in prose", events([{ ...tool("read_site_day"), evidence: ["some words about a meter"] }]), "event_evidence"],
      ["evidence upper-case id", events([{ ...tool("read_site_day"), evidence: [EV.toUpperCase()] }]), "event_evidence"],
      ["evidence outside the items", events([{ ...tool("read_site_day"), evidence: [`${EV}#/summary/x`] }]), "event_evidence"],
      ["evidence with six tokens", events([{ ...tool("read_site_day"), evidence: [`${EV}#/items/a/b/c/d/e/f`] }]), "event_evidence"],
      ["evidence with five tokens", events([{ ...tool("read_site_day"), evidence: [`${EV}#/items/a/b/c/d/e`] }]), null],
      ["evidence not an array", events([{ ...tool("read_site_day"), evidence: EV }]), "event_evidence"],
      ["evidence 200 pointers", events(traceOf(Array(200).fill(EV))), null],
      ["evidence 201 pointers", events(traceOf(Array(201).fill(EV))), "event_evidence"],
      ["reason in prose", events([{ kind: "tool_refused", step: 1, reason: "the model asked for /api/secret" }]), "event_reason"],
      ["code in prose", events([{ kind: "read_refused", step: 1, tool: "read_site_day", code: "free text" }]), "event_code"],
      // Every code the read port can refuse with, including those 20261201130000 added (no_access, read_failed, plugin_disabled).
      ...READ_REFUSALS.map((code): [string, string, string | null] => [
        `code ${code}`,
        events([{ kind: "read_refused", step: 1, tool: "read_site_day", code }]),
        null,
      ]),
      ["budget in prose", events([{ kind: "budget_stop", step: 1, budget: "a sentence" }]), "event_budget"],
    ];
    const rows = ownerRows<{ label: string; err: string | null }>(
      `SELECT v.label, public.fn_operation_agent_run_trace_shape_error(v.doc) AS err
         FROM (VALUES ${cases.map(([label, doc], i) => `(${i}, '${label.replace(/'/g, "''")}', ${doc})`).join(", ")}) AS v(i, label, doc)
        ORDER BY v.i`,
    );
    expect(rows).toHaveLength(cases.length);
    rows.forEach((row, i) => expect(row.err, cases[i][0]).toBe(cases[i][2]));
  });

  it("finish stores a trace that holds each read refusal the host reader can answer with", async () => {
    const trace = READ_REFUSALS.map((code, i) => ({ kind: "read_refused", step: i + 1, tool: "read_investigation", code }));
    const run = await reserveA();
    const { data, error } = await finish(managerA.client, run.id, { _trace: trace });
    expect(error).toBeNull();
    expect(data).toMatchObject({ status: "completed", trace });
  });

  it("finish records a run whose trace fails the shape check as an error with an empty trace, and keeps its figures", async () => {
    for (const trace of [
      [{ kind: "step_start", step: 1, text: "a prompt" }],
      [{ kind: "tool_call", step: 1, tool: "Read the operation", evidence: [] }],
      {},
      [{ kind: "note", step: 1 }],
    ]) {
      const run = await reserveA();
      const { data, error } = await finish(managerA.client, run.id, { _trace: trace, _input_tokens: 777, _cost_micro: 888 });
      expect(error).toBeNull();
      expect(data).toMatchObject({ status: "error", trace: [], input_tokens: 777, cost_micro: 888 });
      expect(runRow(run.id)).toMatchObject({ status: "error", trace: [], input_tokens: 777, cost_micro: 888 });
    }
    const run = await reserveA();
    const ok = await finish(managerA.client, run.id, { _trace: [] });
    expect(ok.error).toBeNull();
    expect(ok.data).toMatchObject({ status: "completed" });
  });

  it("finish stores a trace of exactly 16 KiB, and records one byte more, a long one and a document past the binary gate as errors with an empty trace", async () => {
    const atBound = traceOfSize(16384);
    const overBound = traceOfSize(16385);
    expect(textSize(atBound)).toBe(16384);
    expect(textSize(overBound)).toBe(16385);

    const run = await reserveA();
    const stored = await finish(managerA.client, run.id, { _trace: atBound });
    expect(stored.error).toBeNull();
    expect(stored.data).toMatchObject({ status: "completed", trace: atBound });

    // A valid shape at the pointer cap is still over the size: the bound is the harness's to fit.
    // Over eight times the bound in binary form is refused before anything scans it, whatever it holds.
    for (const trace of [overBound, traceOf(Array(200).fill(pointer(64))), traceOf(Array(3000).fill(pointer(64)))]) {
      const over = await reserveA();
      const { data, error } = await finish(managerA.client, over.id, { _trace: trace, _output_tokens: 4321 });
      expect(error).toBeNull();
      expect(data).toMatchObject({ status: "error", trace: [], output_tokens: 4321 });
      expect(runRow(over.id)).toMatchObject({ status: "error", trace: [] });
    }
  });

  // ── Cascade and retention ──────────────────────────────────────────────

  it("a run goes with its operation, its microgrid and a deleted user's reference is nulled", () => {
    const report = ownerReport<Record<string, number | boolean | null>>(
      `INSERT INTO auth.users (id, instance_id, aud, role, email) VALUES (v_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', v_user::text || '@test.local');
      INSERT INTO public.operations (id, microgrid_id, org_id, window_date, window_tz, window_zone)
        VALUES (v_op, '${F.mgA}', '${F.orgA}', DATE '2026-01-01', '${ZONE}', 'microgrid'),
               (v_op2, '${F.mgCascade}', '${F.orgA}', DATE '2026-01-01', '${ZONE}', 'microgrid');
      INSERT INTO public.operation_agent_runs (id, operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, started_by)
        VALUES (gen_random_uuid(), v_op, '${F.mgA}', '${F.orgA}', 'h', '1.0', 'm', v_user),
               (v_run2, v_op2, '${F.mgCascade}', '${F.orgA}', 'h', '1.0', 'm', NULL);
      DELETE FROM auth.users WHERE id = v_user;
      v_out := jsonb_build_object('starter_nulled', (SELECT started_by IS NULL FROM public.operation_agent_runs WHERE operation_id = v_op));
      DELETE FROM public.operations WHERE id = v_op;
      v_out := v_out || jsonb_build_object('after_operation', (SELECT count(*) FROM public.operation_agent_runs WHERE operation_id = v_op));
      DELETE FROM public.microgrids WHERE id = '${F.mgCascade}';
      v_out := v_out || jsonb_build_object('after_microgrid', (SELECT count(*) FROM public.operation_agent_runs WHERE id = v_run2));`,
      "v_op uuid := gen_random_uuid(); v_op2 uuid := gen_random_uuid(); v_user uuid := gen_random_uuid(); v_run2 uuid := gen_random_uuid();",
    );
    expect(report).toEqual({ starter_nulled: true, after_operation: 0, after_microgrid: 0 });
  });

  it("the retention pass of fn_operation_create deletes an expired operation's run with it, with no change to the pass", async () => {
    const operationId = "a39a0000-0000-4000-9000-d00000000001";
    const runId = "a39a0000-0000-4000-a000-000000000004";
    ownerBlock(
      `INSERT INTO public.operations (id, microgrid_id, org_id, window_date, window_tz, window_zone, status, created_at, ended_at)
         VALUES ('${operationId}', '${F.mgRetention}', '${F.orgA}', DATE '2026-01-01', '${ZONE}', 'microgrid', 'cancelled',
                 now() - interval '100 days', now() - interval '91 days');
       INSERT INTO public.operation_agent_runs
         (id, operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, status, started_at, ended_at)
         VALUES ('${runId}', '${operationId}', '${F.mgRetention}', '${F.orgA}', 'h', '1.0', 'm', 'completed',
                 now() - interval '95 days', now() - interval '95 days')`,
    );
    expect(runRow(runId)).toBeDefined();
    const created = await managerA.client.rpc("fn_operation_create", {
      _microgrid_id: F.mgRetention,
      _window_date: yesterday(),
      _window_tz: ZONE,
      _window_zone: "microgrid",
    });
    expect(created.error).toBeNull();
    expect(ownerRows(`SELECT 1 FROM public.operations WHERE id = '${operationId}'`)).toEqual([]);
    expect(runRow(runId)).toBeUndefined();
  });
});
