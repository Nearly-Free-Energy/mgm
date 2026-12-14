/**
 * monitoring_evaluate.test.ts (migrations 20261209140000 and 20261213100000)
 *
 * Monitoring's scheduled check (#472, MON 5; RFC #454 § 4.3, § 4.9, § 5.1,
 * § 5.3, § 5.4, § 8), against a live local Supabase:
 *   - definitions and privileges: the job (fn_worker_job_spec, its worker
 *     and 'created' event, its cron entry); the four worker functions
 *     SECURITY DEFINER, owned by postgres, search_path pinned, executable by
 *     service_role alone; the tick and the turned-on helper by no API role;
 *     the topic CHECKs naming monitoring.incident;
 *   - through the database API: anon, a signed-in person and an agent token
 *     refused every worker function; the service role refused without a
 *     live lease (worker_lease_not_live), and its malformed arguments
 *     refused before the lease is asked;
 *   - inside owner blocks that are never kept, each holding a lease of the
 *     job's worker: what fn_monitoring_due takes; an incident opened, with
 *     its notice handed to Notifying only while Notifying is on; a repeated
 *     evaluation opening nothing twice; the stale-state check (a state row,
 *     the turned-on time and the labels); Monitoring off; a transition
 *     rolled back with its notice; a resolution and its notice; incidents
 *     left from before Monitoring was turned on again resolved as unchecked
 *     with no notice; a settled run refused; fn_monitoring_mark_attempt;
 *     microgrids attempted but never evaluated (no state row) moving to the
 *     back of the order, so 50 of them cannot keep a healthy one out of a
 *     run, and an organization with Metering off left out of the due list;
 *     monitoring_microgrid_attempts closed to every API role; and
 *     the retention pass, which deletes an organization's old incidents
 *     while Monitoring is off there;
 *   - end to end through the job's TypeScript (leaseWorkerRun,
 *     createMonitoringWorkerRepository, planEvaluation), committed and
 *     cleaned up: three checks of an unreadable backend open one
 *     gateway-offline incident and hand its notice to a subscriber, and the
 *     run settles.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { planEvaluation, type PlannedEvaluation } from "@/lib/monitoring/evaluate";
import { createMonitoringWorkerRepository, evaluationToJson } from "@/lib/monitoring/infrastructure/worker-repository";
import { BUNDLED_DETECTORS } from "@/lib/monitoring/registry";
import { IncidentNoticeFacts } from "@/lib/monitoring/incident-topic";
import { leaseWorkerRun, settleWorkerRun } from "@/lib/runtime/worker-lease";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  mintAgentJwt,
  clientAs,
  LOCAL_SUPABASE_URL,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[monitoring_evaluate] SKIP_RLS_TESTS=1 — skipping suite.");
}

const F = {
  orgA: "a4720000-0000-4000-8000-00000000000a",
  orgB: "a4720000-0000-4000-8000-00000000000b",
  communityA: "a4720000-0000-4000-8001-00000000000a",
  communityB: "a4720000-0000-4000-8001-00000000000b",
  mgA: "a4720000-0000-4000-8002-00000000000a",
  mgB: "a4720000-0000-4000-8002-00000000000b",
  mgNoEdge: "a4720000-0000-4000-8002-0000000000ff",
  edgeA: "a4720000-0000-4000-8003-00000000000a",
  edgeB: "a4720000-0000-4000-8003-00000000000b",
  incident1: "a4720000-0000-4000-8006-000000000001",
  incident2: "a4720000-0000-4000-8006-000000000002",
  incident3: "a4720000-0000-4000-8006-000000000003",
  incident4: "a4720000-0000-4000-8006-000000000004",
  incident5: "a4720000-0000-4000-8006-000000000005",
  // The battery drain's own microgrid and gateway, added by its end-to-end case.
  mgBattery: "a4720000-0000-4000-8002-0000000000bb",
  edgeBattery: "a4720000-0000-4000-8003-0000000000bb",
  // The changed-rule case's own microgrid and gateway.
  mgBatteryRule: "a4720000-0000-4000-8002-0000000000bc",
  edgeBatteryRule: "a4720000-0000-4000-8003-0000000000bc",
  // The meter voltage cases' own microgrids and gateways (#474): one with 200 meters, one with 40.
  mgCap: "a4720000-0000-4000-8002-0000000000cd",
  edgeCap: "a4720000-0000-4000-8003-0000000000cd",
  mgMeters: "a4720000-0000-4000-8002-0000000000cc",
  edgeMeters: "a4720000-0000-4000-8003-0000000000cc",
};
/** The n-th meter (1-based) of the cap's microgrid, and of the sag's. */
const capMeter = (n: number) => `a4720000-0000-4000-800a-${String(n).padStart(12, "0")}`;
const sagMeter = (n: number) => `a4720000-0000-4000-800b-${String(n).padStart(12, "0")}`;

const STAMP = Date.now();
const EMAIL = {
  managerA: `evaluate-mgr-a-${STAMP}@test.local`,
};

const LABELS_A = { microgridName: "Evaluate MG A", timeZone: "Africa/Kampala" };

let managerA: TestUser;

// ── Helpers ─────────────────────────────────────────────────────────────

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[monitoring_evaluate] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

function ownerExec(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[monitoring_evaluate] owner statement failed: ${result.output}`);
}

/** A JSON value as an SQL jsonb literal, dollar-quoted so no character in it needs escaping. */
const jsonb = (value: unknown) => `$j$${JSON.stringify(value)}$j$::jsonb`;

/**
 * Runs PL/pgSQL as the owner, holding a fresh lease of the job's worker
 * (`v_w`, `v_run`) after closing any open run of it, in a block that always
 * ends by raising its report, so nothing it did is kept. `body` adds to
 * `v_res` through `step`, `val` and `apply`.
 */
function leased<T>(body: string): T {
  const result = runAsDatabaseOwner(
    [
      "DO $report$",
      "DECLARE v_res jsonb := '{}'; v_state text; v_detail text; v_msg text; v_w uuid; v_run uuid; v_row record; v_read text;",
      "BEGIN",
      "  SELECT id INTO v_w FROM public.mgm_workers WHERE job = 'monitoring-evaluate' AND org_id IS NULL;",
      "  UPDATE public.mgm_worker_runs SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'",
      "   WHERE worker_id = v_w AND outcome IS NULL;",
      "  INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at)",
      "  VALUES (v_w, now(), now() + interval '5 minutes') RETURNING id INTO v_run;",
      body,
      "  RAISE EXCEPTION 'REPORT|%', v_res;",
      "END",
      "$report$",
    ].join("\n"),
  );
  const match = /REPORT\|(.*)/.exec(result.output);
  if (!match) throw new Error(`[monitoring_evaluate] owner report failed: ${result.output}`);
  return JSON.parse(match[1]) as T;
}

interface StepResult {
  ok: boolean;
  sqlstate?: string;
  detail?: string | null;
  message?: string;
}

/** PL/pgSQL that runs `sql` in a sub-transaction and records how it ended under `name`. */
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

/** PL/pgSQL that records the value of `expr` under `name`. */
function val(name: string, expr: string): string {
  return `  v_res := v_res || jsonb_build_object('${name}', to_jsonb((${expr})));`;
}

/**
 * PL/pgSQL that calls fn_monitoring_apply for `mg` with the leased worker and
 * run, and records its answer under `name`. `evaluations` may hold
 * "__READ__", replaced by `v_read` (a last_evaluated_at read in the block).
 */
function apply(name: string, o: { mg?: string; turnedOn?: string; labels?: unknown; evaluations: unknown[] }): string {
  const turnedOn = o.turnedOn ?? "NULL";
  return [
    "  BEGIN",
    `    SELECT * INTO v_row FROM public.fn_monitoring_apply(v_w, v_run, '${o.mg ?? F.mgA}', ${turnedOn},`,
    `      ${jsonb(o.labels ?? LABELS_A)}, replace($j$${JSON.stringify(o.evaluations)}$j$, '"__READ__"', COALESCE(to_jsonb(v_read)::text, 'null'))::jsonb);`,
    `    v_res := v_res || jsonb_build_object('${name}', to_jsonb(v_row));`,
    "  EXCEPTION WHEN OTHERS THEN",
    "    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_detail = PG_EXCEPTION_DETAIL, v_msg = MESSAGE_TEXT;",
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', false, 'sqlstate', v_state, 'detail', v_detail, 'message', v_msg));`,
    "  END;",
  ].join("\n");
}

/** v_read := the last_evaluated_at of A's gateway-offline site row, as jsonb prints it. */
const READ_SITE_ROW = `  v_read := (SELECT to_jsonb(s.last_evaluated_at) #>> '{}' FROM public.monitoring_detector_state s
                WHERE s.microgrid_id = '${F.mgA}' AND s.detector = 'gateway-offline' AND s.subject_edge_id IS NULL);`;

const T = Date.UTC(2026, 11, 9, 8, 0);
const MIN = 60_000;

/** A gateway-offline site evaluation of A, as the job's TypeScript writes it (evaluationToJson). */
function siteEvaluation(o: {
  read?: string | null;
  transition?: "opened" | "resolved" | null;
  incidentId?: string;
  facts?: Record<string, number>;
}): Record<string, unknown> {
  const resolved = o.transition === "resolved";
  const evaluation: PlannedEvaluation = {
    detector: "gateway-offline",
    subjectEdgeId: null,
    subjectDeviceId: null,
    readEvaluatedAt: o.read ?? null,
    state: {
      open: resolved ? null : { depth: 1, severity: "critical", openedAt: T + 4 * MIN, since: T },
      run: null,
      lastAt: T + (resolved ? 10 : 4) * MIN,
      lastUsableAt: T + (resolved ? 10 : 4) * MIN,
      resolvedAt: resolved ? T + 10 * MIN : null,
    },
    transition: o.transition
      ? {
          kind: o.transition,
          severity: "critical",
          at: T + (resolved ? 10 : 4) * MIN,
          since: resolved ? T + 6 * MIN : T,
          facts: o.facts ?? (resolved ? { readings: 3, durationMs: 6 * MIN } : { readings: 3 }),
          incidentId: o.incidentId ?? F.incident1,
          noticeFacts: {
            microgridId: F.mgA,
            incidentId: o.incidentId ?? F.incident1,
            detector: "gateway-offline",
            subject: "site",
            startedAt: T,
            at: T + (resolved ? 10 : 4) * MIN,
            readings: 3,
            ...(resolved ? { durationMs: 6 * MIN } : {}),
          },
        }
      : null,
  };
  if (!o.transition) evaluation.state = { ...evaluation.state, open: null };
  const json = evaluationToJson(evaluation);
  if (o.read === "__READ__") json.read_evaluated_at = "__READ__";
  return json;
}

/** v_read := the last_evaluated_at of A's battery-charge site row, as jsonb prints it. */
const READ_BATTERY_ROW = `  v_read := (SELECT to_jsonb(s.last_evaluated_at) #>> '{}' FROM public.monitoring_detector_state s
                WHERE s.microgrid_id = '${F.mgA}' AND s.detector = 'battery-charge' AND s.subject_edge_id IS NULL);`;

/**
 * A battery-charge site evaluation of A with a transition (evaluationToJson):
 * opened warn at the first level, or escalated to `depth` of the four levels
 * [60, 40, 30] and the reserve 20, warn above it and critical at it.
 */
function batteryEvaluation(o: { kind: "opened" | "escalated"; depth: number; read?: string }): Record<string, unknown> {
  const levels = [60, 40, 30, 20];
  const severity = o.depth >= levels.length ? "critical" : "warn";
  const at = T + (2 + 2 * o.depth) * MIN;
  const facts = { socPct: levels[o.depth - 1] - 1, levelPct: levels[o.depth - 1], readings: 2 };
  const json = evaluationToJson({
    detector: "battery-charge",
    subjectEdgeId: null,
    subjectDeviceId: null,
    readEvaluatedAt: null,
    state: {
      open: { depth: o.depth, severity, openedAt: T + 4 * MIN, since: T + 2 * MIN },
      run: null,
      lastAt: at,
      lastUsableAt: at,
      resolvedAt: null,
    },
    transition: {
      kind: o.kind,
      severity,
      at,
      since: at - 2 * MIN,
      facts,
      incidentId: F.incident5,
      noticeFacts: { ...facts, microgridId: F.mgA, incidentId: F.incident5, detector: "battery-charge", subject: "site", startedAt: T + 2 * MIN, at },
    },
  });
  if (o.read) json.read_evaluated_at = o.read;
  return json;
}

const pluginRow = (org: string, plugin: string, enabled: boolean) =>
  `INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled) VALUES ('${org}', '${plugin}', '0.1.0', ${enabled})
   ON CONFLICT (org_id, plugin_name) DO UPDATE SET enabled = EXCLUDED.enabled`;

const counts = (name: string, where: string) => val(name, `SELECT count(*) FROM ${where}`);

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

async function insertOrThrow(client: SupabaseClient, table: string, rows: Record<string, unknown> | Record<string, unknown>[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[monitoring_evaluate] fixture insert failed on ${table}: ${error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: Object.values(EMAIL) });
}

const WORKER_FUNCTIONS = {
  fn_monitoring_due: { _worker: F.orgA, _run: F.orgA, _limit: 1 },
  fn_monitoring_apply: { _worker: F.orgA, _run: F.orgA, _microgrid: F.mgA, _turned_on_at: null, _labels: {}, _evaluations: [] },
  fn_monitoring_mark_attempt: { _worker: F.orgA, _run: F.orgA, _microgrid: F.mgA },
  fn_monitoring_retain: { _worker: F.orgA, _run: F.orgA, _limit: 1 },
} as const;

desc("monitoring-evaluate (20261209140000)", () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: F.orgA, name: "Evaluate Org A" },
      { id: F.orgB, name: "Evaluate Org B" },
    ]);
    await insertOrThrow(svc, "communities", [
      { id: F.communityA, org_id: F.orgA, name: "Evaluate Comm A" },
      { id: F.communityB, org_id: F.orgB, name: "Evaluate Comm B" },
    ]);
    await insertOrThrow(svc, "microgrids", [
      { id: F.mgA, community_id: F.communityA, name: LABELS_A.microgridName, currency: "UGX", timezone: LABELS_A.timeZone },
      { id: F.mgNoEdge, community_id: F.communityA, name: "Evaluate MG without a gateway", currency: "UGX", timezone: "Africa/Kampala" },
      { id: F.mgB, community_id: F.communityB, name: "Evaluate MG B", currency: "UGX", timezone: "Africa/Kampala" },
    ]);
    await insertOrThrow(svc, "edges", [
      { id: F.edgeA, microgrid_id: F.mgA, name: "Evaluate edge A", openems_edge_id: "evaluate-edge-a" },
      { id: F.edgeB, microgrid_id: F.mgB, name: "Evaluate edge B", openems_edge_id: "evaluate-edge-b" },
    ]);
    // Monitoring on for A; B has no row, so it is off (the plugin's default).
    // Notifying is off for both until a case turns it on.
    await insertOrThrow(svc, "mgm_plugins", { org_id: F.orgA, plugin_name: "monitoring", version: "0.1.0", enabled: true });

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
  }, 120_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── Definitions and privileges ─────────────────────────────────────────

  it("creates the job: its spec, its one worker with a 'created' event and no actor, and its cron entry every two minutes", () => {
    const [job] = ownerRows<{ plugin: string; scope: string; kind: string; failure_limit: number; while_off: string }>(
      `SELECT * FROM public.fn_worker_job_spec('monitoring-evaluate')`,
    );
    expect(job).toEqual({ plugin: "monitoring", scope: "installation", kind: "application", failure_limit: 5, while_off: "skip" });
    const workers = ownerRows<{ scope_type: string; org_id: string | null; ended_at: string | null; events: { action: string; actor: string | null }[] }>(
      `SELECT w.scope_type, w.org_id, w.ended_at,
              (SELECT jsonb_agg(jsonb_build_object('action', e.action, 'actor', e.actor_user_id))
                 FROM public.mgm_worker_events e WHERE e.worker_id = w.id AND e.action = 'created') AS events
         FROM public.mgm_workers w WHERE w.job = 'monitoring-evaluate'`,
    );
    expect(workers).toEqual([{ scope_type: "installation", org_id: null, ended_at: null, events: [{ action: "created", actor: null }] }]);
    const cron = ownerRows<{ schedule: string; command: string; active: boolean }>(
      `SELECT schedule, command, active FROM cron.job WHERE jobname = 'mgm-monitoring-evaluate'`,
    );
    expect(cron).toEqual([{ schedule: "*/2 * * * *", command: "SELECT public.fn_monitoring_evaluate_tick()", active: true }]);
  });

  it("the worker functions are SECURITY DEFINER and executable by service_role alone; the tick and the turned-on helper by no API role", () => {
    const rows = ownerRows<{
      fn: string;
      definer: boolean;
      owner: string;
      config: string;
      authenticated: boolean;
      anon: boolean;
      service_role: boolean;
      mgm_agent: boolean;
      public: boolean;
    }>(
      `SELECT p.proname AS fn, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS config,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              has_function_privilege('mgm_agent', p.oid, 'EXECUTE') AS mgm_agent,
              COALESCE(p.proacl::text, '') ~ '(^|[{,])=X/' AS public
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('fn_monitoring_due', 'fn_monitoring_apply', 'fn_monitoring_mark_attempt', 'fn_monitoring_retain',
                            'fn_monitoring_evaluate_tick', 'fn_monitoring_turned_on_at')
        ORDER BY 1`,
    );
    const worker = ["fn_monitoring_apply", "fn_monitoring_due", "fn_monitoring_mark_attempt", "fn_monitoring_retain"];
    expect(rows.map((r) => r.fn)).toEqual([...worker, "fn_monitoring_evaluate_tick", "fn_monitoring_turned_on_at"].sort());
    for (const row of rows) {
      expect(row, row.fn).toEqual({
        fn: row.fn,
        definer: row.fn !== "fn_monitoring_turned_on_at",
        owner: "postgres",
        config: '{"search_path=public, pg_temp"}',
        authenticated: false,
        anon: false,
        service_role: worker.includes(row.fn),
        mgm_agent: false,
        public: false,
      });
    }
  });

  it("fn_notifying_enqueue stays executable by no API role: fn_monitoring_apply calls it as its owner", () => {
    const [row] = ownerRows<{ calls: boolean; service_role: boolean; authenticated: boolean; same_owner: boolean }>(
      `SELECT pg_get_functiondef('public.fn_monitoring_apply(uuid, uuid, uuid, timestamptz, jsonb, jsonb)'::regprocedure) ~ 'public\\.fn_notifying_enqueue\\(' AS calls,
              has_function_privilege('service_role', 'public.fn_notifying_enqueue(uuid, uuid, text, text, text, uuid, text, jsonb, jsonb)', 'EXECUTE') AS service_role,
              has_function_privilege('authenticated', 'public.fn_notifying_enqueue(uuid, uuid, text, text, text, uuid, text, jsonb, jsonb)', 'EXECUTE') AS authenticated,
              (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = 'public.fn_monitoring_apply(uuid, uuid, uuid, timestamptz, jsonb, jsonb)'::regprocedure)
                = (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = 'public.fn_notifying_enqueue(uuid, uuid, text, text, text, uuid, text, jsonb, jsonb)'::regprocedure) AS same_owner`,
    );
    expect(row).toEqual({ calls: true, service_role: false, authenticated: false, same_owner: true });
  });

  // ── Through the database API ───────────────────────────────────────────

  it("refuses anon, a signed-in person and an agent token every worker function", async () => {
    const agent = clientAs(await mintAgentJwt(managerA.userId));
    for (const [who, client] of [
      ["anon", anonClient()],
      ["org manager", managerA.client],
      ["agent token", agent],
    ] as const) {
      for (const [fn, args] of Object.entries(WORKER_FUNCTIONS)) {
        const { error } = await client.rpc(fn, args as never);
        expectApiRoleRefused(error, `${who} ${fn}`);
      }
    }
  });

  it("refuses the service role without a live lease, after the arguments", async () => {
    const svc = await serviceClient();
    for (const [fn, args] of Object.entries(WORKER_FUNCTIONS)) {
      const { error } = await svc.rpc(fn, args as never);
      expect(error, fn).not.toBeNull();
      expect({ code: error?.code, details: error?.details }, fn).toEqual({ code: "55000", details: "worker_lease_not_live" });
    }
    const { error } = await svc.rpc("fn_monitoring_due", { ...WORKER_FUNCTIONS.fn_monitoring_due, _limit: 0 } as never);
    expect(error?.details).toBe("monitoring_due_arguments");
    const bad = await svc.rpc("fn_monitoring_apply", { ...WORKER_FUNCTIONS.fn_monitoring_apply, _evaluations: [{ detector: 1 }] } as never);
    expect(bad.error?.details).toBe("monitoring_apply_arguments");
  });

  // ── Inside owner blocks that are never kept ────────────────────────────

  it("fn_monitoring_due takes microgrids with a gateway of organizations with Monitoring on, with their labels, state and rules", () => {
    const r = leased<{ due: { microgrid_id: string; org_id: string; microgrid_name: string; timezone: string; states: unknown[]; rules: unknown[] }[] | null }>(
      [
        `  INSERT INTO public.monitoring_rules (microgrid_id, detector, enabled, params) VALUES ('${F.mgA}', 'grid-outage', false, '{"floorV": 40, "restoreV": 90, "confirmations": 2, "quietMinutes": 10}');`,
        val(
          "due",
          `SELECT jsonb_agg(to_jsonb(d)) FROM public.fn_monitoring_due(v_w, v_run, 200) d
            WHERE d.microgrid_id IN ('${F.mgA}', '${F.mgB}', '${F.mgNoEdge}')`,
        ),
      ].join("\n"),
    );
    expect(r.due).toEqual([
      {
        microgrid_id: F.mgA,
        org_id: F.orgA,
        microgrid_name: LABELS_A.microgridName,
        timezone: LABELS_A.timeZone,
        turned_on_at: null,
        states: [],
        rules: [{ detector: "grid-outage", enabled: false, params: { floorV: 40, restoreV: 90, confirmations: 2, quietMinutes: 10 } }],
      },
    ]);
  });

  it("fn_monitoring_due leaves out an organization with Metering off, which would only hold a slot of the run's cap", () => {
    const r = leased<{ on: unknown[] | null; off: unknown[] | null; back_on: unknown[] | null }>(
      [
        val("on", `SELECT jsonb_agg(d.microgrid_id) FROM public.fn_monitoring_due(v_w, v_run, 200) d WHERE d.microgrid_id = '${F.mgA}'`),
        `  INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled) VALUES ('${F.orgA}', 'metering', '0.1.0', false);`,
        val("off", `SELECT jsonb_agg(d.microgrid_id) FROM public.fn_monitoring_due(v_w, v_run, 200) d WHERE d.microgrid_id = '${F.mgA}'`),
        `  UPDATE public.mgm_plugins SET enabled = true WHERE org_id = '${F.orgA}' AND plugin_name = 'metering';`,
        val("back_on", `SELECT jsonb_agg(d.microgrid_id) FROM public.fn_monitoring_due(v_w, v_run, 200) d WHERE d.microgrid_id = '${F.mgA}'`),
      ].join("\n"),
    );
    expect(r.on).toEqual([F.mgA]);
    expect(r.off).toBeNull();
    expect(r.back_on).toEqual([F.mgA]);
  });

  it("microgrids that were attempted but never evaluated move to the back, so fifty of them cannot keep a healthy one out of every run", () => {
    const r = leased<Record<string, unknown>>(
      [
        // 51 microgrids with a gateway and no state row, all sorting before mgA by id.
        `  INSERT INTO public.microgrids (id, community_id, name, currency, timezone)
           SELECT ('a4720000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '${F.communityA}', 'Evaluate starved ' || n, 'UGX', 'Africa/Kampala'
             FROM generate_series(1, 51) n;`,
        `  INSERT INTO public.edges (microgrid_id, name, openems_edge_id)
           SELECT id, 'Evaluate starved edge', 'evaluate-starved-' || id FROM public.microgrids WHERE name LIKE 'Evaluate starved %';`,
        val("first", `SELECT jsonb_build_object('count', count(*), 'has_a', COALESCE(bool_or(d.microgrid_id = '${F.mgA}'), false)) FROM public.fn_monitoring_due(v_w, v_run, 50) d`),
        // A run that skipped or failed every one of them marks each attempted.
        `  FOR v_row IN SELECT d.microgrid_id FROM public.fn_monitoring_due(v_w, v_run, 50) d LOOP
             PERFORM public.fn_monitoring_mark_attempt(v_w, v_run, v_row.microgrid_id);
           END LOOP;`,
        val("recorded", `SELECT count(*) FROM public.monitoring_microgrid_attempts a JOIN public.microgrids m ON m.id = a.microgrid_id WHERE m.name LIKE 'Evaluate starved %'`),
        val("states", `SELECT count(*) FROM public.monitoring_detector_state s JOIN public.microgrids m ON m.id = s.microgrid_id WHERE m.name LIKE 'Evaluate starved %'`),
        val("second", `SELECT jsonb_build_object('count', count(*), 'has_a', COALESCE(bool_or(d.microgrid_id = '${F.mgA}'), false)) FROM public.fn_monitoring_due(v_w, v_run, 50) d`),
        // A microgrid that no longer exists is not recorded, and nothing raises.
        val("gone", `public.fn_monitoring_mark_attempt(v_w, v_run, gen_random_uuid())`),
        // Deleting a microgrid takes its attempt with it.
        `  DELETE FROM public.microgrids WHERE name = 'Evaluate starved 1';`,
        val("after_delete", `SELECT count(*) FROM public.monitoring_microgrid_attempts a JOIN public.microgrids m ON m.id = a.microgrid_id WHERE m.name LIKE 'Evaluate starved %'`),
        val("orphans", `SELECT count(*) FROM public.monitoring_microgrid_attempts a WHERE NOT EXISTS (SELECT 1 FROM public.microgrids m WHERE m.id = a.microgrid_id)`),
      ].join("\n"),
    );
    expect(r.first).toEqual({ count: 50, has_a: false });
    expect(r.recorded).toBe(50);
    expect(r.states).toBe(0);
    // The 51st (never attempted) and mgA (never attempted) now lead the 50 attempted ones.
    expect(r.second).toEqual({ count: 50, has_a: true });
    expect(r.gone).toBe(0);
    expect(r.after_delete).toBe(49);
    expect(r.orphans).toBe(0);
  });

  it("monitoring_microgrid_attempts has row security on, no policy and no privilege for any API role", () => {
    const [table] = ownerRows<{ rls: boolean; policies: number }>(
      `SELECT c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
         FROM pg_class c WHERE c.oid = 'public.monitoring_microgrid_attempts'::regclass`,
    );
    expect(table).toEqual({ rls: true, policies: 0 });
    const [{ g: grants }] = ownerRows<{ g: Record<string, boolean> }>(
      `SELECT jsonb_object_agg(r, has_table_privilege(r, 'public.monitoring_microgrid_attempts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')) AS g
         FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'mgm_agent']) r`,
    );
    expect(grants).toEqual({ anon: false, authenticated: false, service_role: false, mgm_agent: false });
  });

  it("opens an incident and hands its notice over only while Notifying is on; a repeated evaluation opens nothing twice", () => {
    const opened = siteEvaluation({ transition: "opened" });
    const r = leased<Record<string, unknown>>(
      [
        // Notifying off (no row): the incident, no notice.
        apply("off", { evaluations: [opened] }),
        counts("incidents_off", `public.monitoring_incidents WHERE microgrid_id = '${F.mgA}' AND resolved_at IS NULL`),
        counts("notices_off", `public.notifying_notices WHERE org_id = '${F.orgA}'`),
        val("incident", `SELECT jsonb_build_object('id', id, 'org', org_id, 'severity', severity, 'facts', facts,
                           'started', started_at = '${new Date(T).toISOString()}'::timestamptz,
                           'opened', opened_at = '${new Date(T + 4 * MIN).toISOString()}'::timestamptz)
                           FROM public.monitoring_incidents WHERE id = '${F.incident1}'`),
        val("state", `SELECT jsonb_build_object('open_depth', open_depth, 'open_severity', open_severity, 'evaluated', last_evaluated_at = now(), 'attempted', last_attempt_at = now())
                        FROM public.monitoring_detector_state WHERE microgrid_id = '${F.mgA}' AND detector = 'gateway-offline'`),
        // The same evaluation again: the row now exists where it read none.
        apply("again", { evaluations: [opened] }),
        // A repeated opening with the state as read now: the open incident stays single.
        READ_SITE_ROW,
        apply("reopen", { evaluations: [siteEvaluation({ read: "__READ__", transition: "opened", incidentId: F.incident2 })] }),
        counts("incidents_again", `public.monitoring_incidents WHERE microgrid_id = '${F.mgA}'`),
      ].join("\n"),
    );
    expect(r.off).toEqual({ disposition: "applied", opened: 1, escalated: 0, resolved: 0, unchecked: 0, notices: 0 });
    expect(r.incidents_off).toBe(1);
    expect(r.notices_off).toBe(0);
    expect(r.incident).toEqual({ id: F.incident1, org: F.orgA, severity: "critical", facts: { readings: 3 }, started: true, opened: true });
    expect(r.state).toEqual({ open_depth: 1, open_severity: "critical", evaluated: true, attempted: true });
    expect(r.again).toMatchObject({ disposition: "stale", opened: 0 });
    expect(r.reopen).toMatchObject({ disposition: "stale", opened: 0 });
    expect(r.incidents_again).toBe(1);
  });

  it("with Notifying on, stores the notice with the incident's labels and dedupe key, one delivery per subscriber, and a repeated hand-over stores no second notice", () => {
    const r = leased<Record<string, unknown>>(
      [
        `  ${pluginRow(F.orgA, "notifying", true)};`,
        `  INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
           VALUES ('${managerA.userId}', '${F.orgA}', 'monitoring.incident', 'email', 'warn');`,
        apply("on", { evaluations: [siteEvaluation({ transition: "opened" })] }),
        val("notice", `SELECT jsonb_build_object('event', event, 'severity', severity, 'source', source_id, 'dedupe', dedupe_key,
                         'labels', labels, 'facts', facts) FROM public.notifying_notices WHERE org_id = '${F.orgA}'`),
        counts("deliveries", `public.notifying_deliveries WHERE org_id = '${F.orgA}'`),
        // The incident resolves: its notice carries the severity it had.
        READ_SITE_ROW,
        apply("resolved", { evaluations: [siteEvaluation({ read: "__READ__", transition: "resolved" })] }),
        val("resolution", `SELECT jsonb_build_object('resolution', resolution, 'facts', facts) FROM public.monitoring_incidents WHERE id = '${F.incident1}'`),
        val("events", `SELECT jsonb_agg(jsonb_build_object('event', event, 'severity', severity, 'dedupe', dedupe_key) ORDER BY created_at, event)
                         FROM public.notifying_notices WHERE org_id = '${F.orgA}'`),
        // The same hand-over again (a dedupe key already stored) answers the stored notice.
        val("existing", `SELECT disposition FROM public.fn_notifying_enqueue(v_w, '${F.orgA}', 'monitoring.incident', 'opened', 'critical',
                           '${F.incident1}', '${F.incident1}:opened', '{}'::jsonb, '{}'::jsonb)`),
        counts("notices", `public.notifying_notices WHERE org_id = '${F.orgA}'`),
      ].join("\n"),
    );
    expect(r.on).toEqual({ disposition: "applied", opened: 1, escalated: 0, resolved: 0, unchecked: 0, notices: 1 });
    const notice = r.notice as { facts: unknown };
    expect(r.notice).toMatchObject({
      event: "opened",
      severity: "critical",
      source: F.incident1,
      dedupe: `${F.incident1}:opened`,
      labels: LABELS_A,
    });
    expect(IncidentNoticeFacts.safeParse(notice.facts).success).toBe(true);
    expect(r.deliveries).toBe(1);
    expect(r.resolved).toEqual({ disposition: "applied", opened: 0, escalated: 0, resolved: 1, unchecked: 0, notices: 1 });
    expect(r.resolution).toEqual({ resolution: "recovered", facts: { readings: 3, durationMs: 6 * MIN } });
    expect(r.events).toEqual([
      { event: "opened", severity: "critical", dedupe: `${F.incident1}:opened` },
      { event: "resolved", severity: "critical", dedupe: `${F.incident1}:resolved` },
    ]);
    expect(r.existing).toBe("existing");
    expect(r.notices).toBe(2);
  });

  it("updates the incident on every escalation, and hands Notifying an escalation only when it raises the severity (20261213100000)", () => {
    const r = leased<Record<string, unknown>>(
      [
        `  ${pluginRow(F.orgA, "notifying", true)};`,
        `  INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
           VALUES ('${managerA.userId}', '${F.orgA}', 'monitoring.incident', 'email', 'warn');`,
        apply("opened", { evaluations: [batteryEvaluation({ kind: "opened", depth: 1 })] }),
        // A further warn level: the incident moves, nothing is mailed.
        READ_BATTERY_ROW,
        apply("warn", { evaluations: [batteryEvaluation({ kind: "escalated", depth: 2, read: "__READ__" })] }),
        val("after_warn", `SELECT jsonb_build_object('severity', severity, 'escalated', escalated_at = '${new Date(T + 6 * MIN).toISOString()}'::timestamptz, 'facts', facts)
                             FROM public.monitoring_incidents WHERE id = '${F.incident5}'`),
        READ_BATTERY_ROW,
        apply("warn_again", { evaluations: [batteryEvaluation({ kind: "escalated", depth: 3, read: "__READ__" })] }),
        counts("notices_warn", `public.notifying_notices WHERE source_id = '${F.incident5}'`),
        // The reserve: warn to critical, mailed once.
        READ_BATTERY_ROW,
        apply("critical", { evaluations: [batteryEvaluation({ kind: "escalated", depth: 4, read: "__READ__" })] }),
        val("after_critical", `SELECT jsonb_build_object('severity', severity, 'escalated', escalated_at = '${new Date(T + 10 * MIN).toISOString()}'::timestamptz, 'level', facts -> 'levelPct')
                                 FROM public.monitoring_incidents WHERE id = '${F.incident5}'`),
        // One transaction, one created_at: ordered by event.
        val("events", `SELECT jsonb_agg(jsonb_build_object('event', event, 'severity', severity, 'dedupe', dedupe_key) ORDER BY event)
                         FROM public.notifying_notices WHERE source_id = '${F.incident5}'`),
      ].join("\n"),
    );
    expect(r.opened).toEqual({ disposition: "applied", opened: 1, escalated: 0, resolved: 0, unchecked: 0, notices: 1 });
    expect(r.warn).toEqual({ disposition: "applied", opened: 0, escalated: 1, resolved: 0, unchecked: 0, notices: 0 });
    expect(r.after_warn).toEqual({ severity: "warn", escalated: true, facts: { socPct: 39, levelPct: 40, readings: 2 } });
    expect(r.warn_again).toEqual({ disposition: "applied", opened: 0, escalated: 1, resolved: 0, unchecked: 0, notices: 0 });
    expect(r.notices_warn).toBe(1);
    expect(r.critical).toEqual({ disposition: "applied", opened: 0, escalated: 1, resolved: 0, unchecked: 0, notices: 1 });
    expect(r.after_critical).toEqual({ severity: "critical", escalated: true, level: 20 });
    expect(r.events).toEqual([
      { event: "escalated", severity: "critical", dedupe: `${F.incident5}:escalated` },
      { event: "opened", severity: "warn", dedupe: `${F.incident5}:opened` },
    ]);
  });

  it("writes nothing, as stale, when a state row, the turned-on time or the labels differ from what the route read, and nothing while Monitoring is off", () => {
    const r = leased<Record<string, unknown>>(
      [
        apply("first", { evaluations: [siteEvaluation({ transition: null })] }),
        apply("state", { evaluations: [siteEvaluation({ read: "2026-01-01T00:00:00+00:00", transition: "opened" })] }),
        READ_SITE_ROW,
        apply("turned_on", { turnedOn: "'2026-01-01T00:00:00Z'", evaluations: [siteEvaluation({ read: "__READ__", transition: "opened" })] }),
        apply("labels", { labels: { ...LABELS_A, microgridName: "Renamed" }, evaluations: [siteEvaluation({ read: "__READ__", transition: "opened" })] }),
        apply("other_mg", { mg: F.mgB, labels: { microgridName: "Evaluate MG B", timeZone: "Africa/Kampala" }, evaluations: [] }),
        counts("incidents", `public.monitoring_incidents WHERE microgrid_id IN ('${F.mgA}', '${F.mgB}')`),
        `  ${pluginRow(F.orgA, "monitoring", false)};`,
        apply("off", { evaluations: [siteEvaluation({ read: "__READ__", transition: "opened" })] }),
        counts("incidents_off", `public.monitoring_incidents WHERE microgrid_id = '${F.mgA}'`),
      ].join("\n"),
    );
    expect(r.first).toMatchObject({ disposition: "applied", opened: 0 });
    for (const name of ["state", "turned_on", "labels"]) expect(r[name], name).toMatchObject({ disposition: "stale", opened: 0 });
    expect(r.other_mg).toMatchObject({ disposition: "plugin_off" });
    expect(r.incidents).toBe(0);
    expect(r.off).toMatchObject({ disposition: "plugin_off", opened: 0 });
    expect(r.incidents_off).toBe(0);
  });

  it("rolls a microgrid's transition back with its notice when a later write is refused", () => {
    const bad = { ...siteEvaluation({ transition: "opened", incidentId: F.incident2, facts: { readings: 3, text: 1 } }) };
    (bad as Record<string, unknown>).subject_edge_id = F.edgeA;
    ((bad.transition as Record<string, unknown>).notice_facts as Record<string, unknown>).subject = "gateway";
    const r = leased<Record<string, unknown>>(
      [
        `  ${pluginRow(F.orgA, "notifying", true)};`,
        `  INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
           VALUES ('${managerA.userId}', '${F.orgA}', 'monitoring.incident', 'email', 'info');`,
        apply("both", { evaluations: [siteEvaluation({ transition: "opened" }), bad] }),
        counts("incidents", `public.monitoring_incidents WHERE microgrid_id = '${F.mgA}'`),
        counts("states", `public.monitoring_detector_state WHERE microgrid_id = '${F.mgA}'`),
        counts("notices", `public.notifying_notices WHERE org_id = '${F.orgA}'`),
      ].join("\n"),
    );
    expect(r.both).toMatchObject({ ok: false, sqlstate: "23514" });
    expect(r.incidents).toBe(0);
    expect(r.states).toBe(0);
    expect(r.notices).toBe(0);
  });

  it("resolves an incident left open from before Monitoring was last turned on as unchecked, with no notice, and opens the condition afresh", () => {
    const r = leased<Record<string, unknown>>(
      [
        `  ${pluginRow(F.orgA, "notifying", true)};`,
        `  INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
           VALUES ('${managerA.userId}', '${F.orgA}', 'monitoring.incident', 'email', 'info');`,
        `  INSERT INTO public.monitoring_incidents (id, org_id, microgrid_id, detector, severity, started_at, opened_at, facts)
           VALUES ('${F.incident3}', '${F.orgA}', '${F.mgA}', 'gateway-offline', 'critical', now() - interval '2 hours', now() - interval '2 hours', '{"readings": 3}');`,
        `  INSERT INTO public.monitoring_detector_state (microgrid_id, detector, open_depth, open_severity, open_opened_at, open_since, last_evaluated_at, last_attempt_at)
           VALUES ('${F.mgA}', 'gateway-offline', 1, 'critical', now() - interval '2 hours', now() - interval '2 hours', now() - interval '90 minutes', now() - interval '90 minutes');`,
        `  INSERT INTO public.mgm_plugin_audit_log (org_id, plugin_name, action, previous_enabled, new_enabled, created_at)
           VALUES ('${F.orgA}', 'monitoring', 'disabled', true, false, now() - interval '80 minutes'),
                  ('${F.orgA}', 'monitoring', 'enabled', false, true, now() - interval '10 minutes'),
                  ('${F.orgA}', 'monitoring', 'enabled', true, true, now() - interval '5 minutes');`,
        val("due", `SELECT jsonb_build_object('turned_on', d.turned_on_at = now() - interval '10 minutes',
                        'open_incident', d.states -> 0 ->> 'open_incident_id')
                      FROM public.fn_monitoring_due(v_w, v_run, 200) d WHERE d.microgrid_id = '${F.mgA}'`),
        READ_SITE_ROW,
        apply("reset", {
          turnedOn: "now() - interval '10 minutes'",
          evaluations: [siteEvaluation({ read: "__READ__", transition: "opened", incidentId: F.incident4 })],
        }),
        val("old", `SELECT jsonb_build_object('resolution', resolution, 'resolved', resolved_at IS NOT NULL) FROM public.monitoring_incidents WHERE id = '${F.incident3}'`),
        val("new_open", `SELECT resolved_at IS NULL FROM public.monitoring_incidents WHERE id = '${F.incident4}'`),
        val("events", `SELECT jsonb_agg(source_id::text || ':' || event) FROM public.notifying_notices WHERE org_id = '${F.orgA}'`),
      ].join("\n"),
    );
    // The newest row that turned it on from off, not the re-save after it.
    expect(r.due).toEqual({ turned_on: true, open_incident: F.incident3 });
    expect(r.reset).toEqual({ disposition: "applied", opened: 1, escalated: 0, resolved: 0, unchecked: 1, notices: 1 });
    expect(r.old).toEqual({ resolution: "unchecked", resolved: true });
    expect(r.new_open).toBe(true);
    expect(r.events).toEqual([`${F.incident4}:opened`]);
  });

  it("refuses a run that is no longer a live lease, and stamps only the microgrid's rows on an attempt", () => {
    const r = leased<Record<string, StepResult | number | boolean>>(
      [
        `  INSERT INTO public.monitoring_detector_state (microgrid_id, detector, last_evaluated_at, last_attempt_at)
           VALUES ('${F.mgA}', 'gateway-offline', now() - interval '1 hour', now() - interval '1 hour'),
                  ('${F.mgB}', 'gateway-offline', now() - interval '1 hour', now() - interval '1 hour');`,
        val("marked", `public.fn_monitoring_mark_attempt(v_w, v_run, '${F.mgA}')`),
        val("a_now", `SELECT last_attempt_at = now() AND last_evaluated_at < now() FROM public.monitoring_detector_state WHERE microgrid_id = '${F.mgA}'`),
        val("b_kept", `SELECT last_attempt_at < now() FROM public.monitoring_detector_state WHERE microgrid_id = '${F.mgB}'`),
        "  PERFORM public.fn_worker_run_settle(v_w, 'succeeded', NULL, NULL, v_run);",
        step("apply_settled", `PERFORM public.fn_monitoring_apply(v_w, v_run, '${F.mgA}', NULL, ${jsonb(LABELS_A)}, '[]'::jsonb)`),
        step("mark_settled", `PERFORM public.fn_monitoring_mark_attempt(v_w, v_run, '${F.mgA}')`),
        step("other_worker", `PERFORM public.fn_monitoring_retain(gen_random_uuid(), v_run, 1)`),
      ].join("\n"),
    );
    expect(r.marked).toBe(1);
    expect(r.a_now).toBe(true);
    expect(r.b_kept).toBe(true);
    for (const name of ["apply_settled", "mark_settled", "other_worker"]) {
      expect(r[name], name).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_lease_not_live" });
    }
  });

  it("deletes incidents resolved more than 400 days ago, whatever the organization's Monitoring state, a bounded number at a time", () => {
    const r = leased<Record<string, unknown>>(
      [
        // B has Monitoring off; its old incidents go all the same.
        `  INSERT INTO public.monitoring_incidents (id, org_id, microgrid_id, detector, severity, started_at, opened_at, resolved_at, resolution, facts)
           VALUES ('${F.incident1}', '${F.orgB}', '${F.mgB}', 'gateway-offline', 'critical', now() - interval '420 days', now() - interval '420 days', now() - interval '410 days', 'recovered', '{"readings": 3, "durationMs": 0}'),
                  ('${F.incident2}', '${F.orgB}', '${F.mgB}', 'gateway-offline', 'critical', now() - interval '420 days', now() - interval '420 days', now() - interval '405 days', 'recovered', '{"readings": 3, "durationMs": 0}'),
                  ('${F.incident3}', '${F.orgB}', '${F.mgB}', 'gateway-offline', 'critical', now() - interval '420 days', now() - interval '420 days', now() - interval '399 days', 'recovered', '{"readings": 3, "durationMs": 0}'),
                  ('${F.incident4}', '${F.orgB}', '${F.mgB}', 'gateway-offline', 'critical', now() - interval '420 days', now() - interval '420 days', NULL, NULL, '{"readings": 3}');`,
        val("b_monitoring", `public.mgm_plugin_enabled_for_org('${F.orgB}', 'monitoring')`),
        val("first", `SELECT to_jsonb(x) FROM public.fn_monitoring_retain(v_w, v_run, 1) x`),
        val("left_after_first", `SELECT jsonb_agg(id ORDER BY id) FROM public.monitoring_incidents WHERE microgrid_id = '${F.mgB}'`),
        val("second", `SELECT to_jsonb(x) FROM public.fn_monitoring_retain(v_w, v_run, 1000) x`),
        val("left", `SELECT jsonb_agg(id ORDER BY id) FROM public.monitoring_incidents WHERE microgrid_id = '${F.mgB}'`),
      ].join("\n"),
    );
    expect(r.b_monitoring).toBe(false);
    const first = r.first as { deleted: number; oldest_eligible_seconds: number };
    expect(first.deleted).toBe(1);
    // The one left eligible became so five days ago.
    expect(first.oldest_eligible_seconds).toBeGreaterThan(5 * 86_400 - 60);
    expect(first.oldest_eligible_seconds).toBeLessThan(5 * 86_400 + 60);
    expect(r.left_after_first).toEqual([F.incident2, F.incident3, F.incident4]);
    expect(r.second).toEqual({ deleted: 1, oldest_eligible_seconds: null });
    expect(r.left).toEqual([F.incident3, F.incident4]);
  });

  // ── End to end through the job's TypeScript ────────────────────────────

  it("three checks of an unreadable backend open one gateway-offline incident and hand its notice to a subscriber", async () => {
    const svc = await serviceClient();
    // Notifying on for A, and A's manager subscribed through their own client.
    await insertOrThrow(svc, "mgm_plugins", { org_id: F.orgA, plugin_name: "notifying", version: "0.1.0", enabled: true });
    const subscribed = await managerA.client.rpc("fn_notifying_subscribe", {
      _org_id: F.orgA,
      _topic: "monitoring.incident",
      _channel: "email",
      _minimum_severity: "warn",
    });
    expect(subscribed.error).toBeNull();

    // A run of the real worker: close any open run first, as the next lease would once it expired.
    ownerExec(
      `UPDATE public.mgm_worker_runs r SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'
         FROM public.mgm_workers w WHERE w.id = r.worker_id AND w.job = 'monitoring-evaluate' AND r.outcome IS NULL`,
    );
    const leased = await leaseWorkerRun(svc, "monitoring-evaluate");
    expect(leased.status).toBe("leased");
    if (leased.status !== "leased") return;
    const repository = createMonitoringWorkerRepository(svc, leased.lease);
    let ids = 0;
    const answers: unknown[] = [];
    try {
      const start = Date.now();
      for (let i = 0; i < 3; i++) {
        const due = (await repository.due(200)).find((m) => m.microgridId === F.mgA);
        expect(due, `check ${i}`).toBeDefined();
        const plan = planEvaluation({
          microgridId: F.mgA,
          reading: { at: start + i * 2 * MIN, site: null },
          gatewayEdgeIds: [F.edgeA],
          meterDeviceIds: [],
          conditions: due!.conditions,
          rules: due!.rules,
          detectors: [BUNDLED_DETECTORS["gateway-offline"], BUNDLED_DETECTORS["grid-outage"]],
          newIncidentId: () => `a4720000-0000-4000-8007-00000000000${++ids}`,
        });
        answers.push(
          await repository.apply({ microgridId: F.mgA, turnedOnAt: due!.turnedOnAt, labels: due!.labels, evaluations: plan.evaluations })
        );
      }
    } finally {
      await settleWorkerRun(svc, leased.lease, "succeeded", { counts: { test: 1 } });
    }

    expect(answers.map((a) => (a as { disposition: string }).disposition)).toEqual(["applied", "applied", "applied"]);
    expect(answers.map((a) => (a as { opened: number }).opened)).toEqual([0, 0, 1]);
    expect(answers[2]).toMatchObject({ notices: 1 });
    const incidents = ownerRows<{ detector: string; subject_edge_id: string | null; severity: string; facts: unknown }>(
      `SELECT detector, subject_edge_id, severity, facts FROM public.monitoring_incidents WHERE microgrid_id = '${F.mgA}'`,
    );
    expect(incidents).toEqual([{ detector: "gateway-offline", subject_edge_id: null, severity: "critical", facts: { readings: 3 } }]);
    const notices = ownerRows<{ event: string; facts: unknown; labels: unknown; deliveries: number }>(
      `SELECT n.event, n.facts, n.labels, (SELECT count(*) FROM public.notifying_deliveries d WHERE d.notice_id = n.id)::int AS deliveries
         FROM public.notifying_notices n WHERE n.org_id = '${F.orgA}'`,
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ event: "opened", labels: LABELS_A, deliveries: 1 });
    expect(IncidentNoticeFacts.parse(notices[0].facts)).toMatchObject({ microgridId: F.mgA, detector: "gateway-offline", subject: "site", readings: 3 });
    // The gateway's own state is written too, judged as no data while the backend is unreadable.
    const states = ownerRows<{ subject_edge_id: string | null; open: boolean }>(
      `SELECT subject_edge_id, open_depth IS NOT NULL AS open FROM public.monitoring_detector_state
        WHERE microgrid_id = '${F.mgA}' AND detector = 'gateway-offline' ORDER BY subject_edge_id NULLS FIRST`,
    );
    expect(states).toEqual([
      { subject_edge_id: null, open: true },
      { subject_edge_id: F.edgeA, open: false },
    ]);
  });
  // Each battery case runs the evaluation several times and reads the
  // database as its owner between runs, one `supabase db query` process per
  // read: 3.6 to 4.6 seconds on a quiet machine, so the default 5 seconds
  // failed it on a busy CI runner (#511's Database tests).
  const BATTERY_RUN_TIMEOUT_MS = 30_000;
  it("a battery drained through three warn levels to its reserve and charged again opens, escalates three times and resolves, and hands over three notices: opened, escalated critical, resolved (#474)", async () => {
    const svc = await serviceClient();
    // Its own microgrid and gateway in A, so the incidents and notices counted are the drain's alone.
    await insertOrThrow(svc, "microgrids", {
      id: F.mgBattery,
      community_id: F.communityA,
      name: "Evaluate MG battery",
      currency: "UGX",
      timezone: "Africa/Kampala",
    });
    await insertOrThrow(svc, "edges", { id: F.edgeBattery, microgrid_id: F.mgBattery, name: "Evaluate edge battery", openems_edge_id: "evaluate-edge-battery" });
    // Notifying on for A, and A's manager told of warnings and worse.
    ownerExec(pluginRow(F.orgA, "notifying", true));
    ownerExec(
      `INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
       SELECT '${managerA.userId}', '${F.orgA}', 'monitoring.incident', 'email', 'warn'
        WHERE NOT EXISTS (SELECT 1 FROM public.notifying_subscriptions
                           WHERE user_id = '${managerA.userId}' AND org_id = '${F.orgA}' AND topic = 'monitoring.incident' AND channel = 'email')`,
    );
    // The rule, set as a person sets it.
    const rule = { levelsPct: [60, 40, 30], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 2, quietMinutes: 5 };
    const set = await managerA.client.rpc("fn_monitoring_set_rule", { _microgrid_id: F.mgBattery, _detector: "battery-charge", _enabled: true, _params: rule });
    expect(set.error).toBeNull();

    ownerExec(
      `UPDATE public.mgm_worker_runs r SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'
         FROM public.mgm_workers w WHERE w.id = r.worker_id AND w.job = 'monitoring-evaluate' AND r.outcome IS NULL`,
    );
    const leased = await leaseWorkerRun(svc, "monitoring-evaluate");
    expect(leased.status).toBe("leased");
    if (leased.status !== "leased") return;
    const repository = createMonitoringWorkerRepository(svc, leased.lease);
    const answers: { disposition: string; opened: number; escalated: number; resolved: number; notices: number }[] = [];
    let ids = 0;
    try {
      const start = Date.now();
      const charges = [70, 55, 55, 35, 35, 25, 25, 15, 15, 70, 70];
      for (const [i, socPct] of charges.entries()) {
        const at = start + i * 2 * MIN;
        const due = (await repository.due(200)).find((m) => m.microgridId === F.mgBattery);
        expect(due, `check ${i}`).toBeDefined();
        const plan = planEvaluation({
          microgridId: F.mgBattery,
          reading: { at, site: { readAt: at, gateways: [], grid: {}, battery: { socPct: { value: socPct, at } }, meters: [] } },
          gatewayEdgeIds: [F.edgeBattery],
          meterDeviceIds: [],
          conditions: due!.conditions,
          rules: due!.rules,
          detectors: [BUNDLED_DETECTORS["battery-charge"]],
          newIncidentId: () => `a4720000-0000-4000-8008-00000000000${++ids}`,
        });
        for (const e of plan.evaluations) {
          if (e.transition) expect(IncidentNoticeFacts.safeParse(e.transition.noticeFacts).success, `notice ${i}`).toBe(true);
        }
        answers.push(
          (await repository.apply({ microgridId: F.mgBattery, turnedOnAt: due!.turnedOnAt, labels: due!.labels, evaluations: plan.evaluations })) as never,
        );
      }
    } finally {
      await settleWorkerRun(svc, leased.lease, "succeeded", { counts: { test: 1 } });
    }

    expect(answers.every((a) => a.disposition === "applied")).toBe(true);
    const sum = (key: "opened" | "escalated" | "resolved" | "notices") => answers.reduce((n, a) => n + a[key], 0);
    // Every escalation is applied; only the one to the reserve is handed over.
    expect({ opened: sum("opened"), escalated: sum("escalated"), resolved: sum("resolved"), notices: sum("notices") }).toEqual({
      opened: 1,
      escalated: 3,
      resolved: 1,
      notices: 3,
    });
    const incidents = ownerRows<{ id: string; severity: string; resolution: string; escalated: boolean }>(
      `SELECT id, severity, resolution, escalated_at IS NOT NULL AS escalated FROM public.monitoring_incidents WHERE microgrid_id = '${F.mgBattery}'`,
    );
    expect(incidents).toHaveLength(1);
    expect(incidents[0]).toMatchObject({ severity: "critical", resolution: "recovered", escalated: true });
    const notices = ownerRows<{ event: string; severity: string; facts: { levelPct?: number }; deliveries: number }>(
      `SELECT n.event, n.severity, n.facts, (SELECT count(*) FROM public.notifying_deliveries d WHERE d.notice_id = n.id)::int AS deliveries
         FROM public.notifying_notices n WHERE n.source_id = '${incidents[0].id}' ORDER BY n.created_at, n.event`,
    );
    expect(notices.map((n) => [n.event, n.severity])).toEqual([
      ["opened", "warn"],
      ["escalated", "critical"],
      ["resolved", "critical"],
    ]);
    // The escalation mailed is the one to the reserve.
    expect(notices[1].facts.levelPct).toBe(20);
    expect(notices.every((n) => n.deliveries === 1)).toBe(true);
  }, BATTERY_RUN_TIMEOUT_MS);

  it("a battery rule changed while its critical incident is open never plans a lower severity, so the microgrid keeps applying, and mails nothing for an escalation that stays critical (#474)", async () => {
    const svc = await serviceClient();
    await insertOrThrow(svc, "microgrids", {
      id: F.mgBatteryRule,
      community_id: F.communityA,
      name: "Evaluate MG battery rule",
      currency: "UGX",
      timezone: "Africa/Kampala",
    });
    await insertOrThrow(svc, "edges", { id: F.edgeBatteryRule, microgrid_id: F.mgBatteryRule, name: "Evaluate edge battery rule", openems_edge_id: "evaluate-edge-battery-rule" });
    ownerExec(pluginRow(F.orgA, "notifying", true));
    ownerExec(
      `INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
       SELECT '${managerA.userId}', '${F.orgA}', 'monitoring.incident', 'email', 'warn'
        WHERE NOT EXISTS (SELECT 1 FROM public.notifying_subscriptions
                           WHERE user_id = '${managerA.userId}' AND org_id = '${F.orgA}' AND topic = 'monitoring.incident' AND channel = 'email')`,
    );
    const setRule = async (params: Record<string, unknown>) => {
      const set = await managerA.client.rpc("fn_monitoring_set_rule", { _microgrid_id: F.mgBatteryRule, _detector: "battery-charge", _enabled: true, _params: params });
      expect(set.error).toBeNull();
    };
    // The reserve its only level: 18% opens critical.
    await setRule({ levelsPct: [], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 2, quietMinutes: 5 });

    ownerExec(
      `UPDATE public.mgm_worker_runs r SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'
         FROM public.mgm_workers w WHERE w.id = r.worker_id AND w.job = 'monitoring-evaluate' AND r.outcome IS NULL`,
    );
    const leased = await leaseWorkerRun(svc, "monitoring-evaluate");
    expect(leased.status).toBe("leased");
    if (leased.status !== "leased") return;
    const repository = createMonitoringWorkerRepository(svc, leased.lease);
    const answers: { disposition: string; opened: number; escalated: number; resolved: number; notices: number }[] = [];
    let ids = 0;
    const start = Date.now();
    const check = async (i: number, socPct: number) => {
      const at = start + i * 2 * MIN;
      const due = (await repository.due(200)).find((m) => m.microgridId === F.mgBatteryRule);
      expect(due, `check ${i}`).toBeDefined();
      const plan = planEvaluation({
        microgridId: F.mgBatteryRule,
        reading: { at, site: { readAt: at, gateways: [], grid: {}, battery: { socPct: { value: socPct, at } }, meters: [] } },
        gatewayEdgeIds: [F.edgeBatteryRule],
        meterDeviceIds: [],
        conditions: due!.conditions,
        rules: due!.rules,
        detectors: [BUNDLED_DETECTORS["battery-charge"]],
        newIncidentId: () => `a4720000-0000-4000-8009-00000000000${++ids}`,
      });
      answers.push(
        (await repository.apply({ microgridId: F.mgBatteryRule, turnedOnAt: due!.turnedOnAt, labels: due!.labels, evaluations: plan.evaluations })) as never,
      );
    };
    try {
      await check(0, 18);
      await check(1, 18);
      // Four warn levels over a reserve of 10%: 18% is now four warn levels deep.
      await setRule({ levelsPct: [60, 50, 40, 30], reservePct: 10, cutoffPct: 5, marginPct: 5, confirmations: 2, quietMinutes: 5 });
      await check(2, 18);
      await check(3, 18);
      await check(4, 9);
      await check(5, 9);
    } finally {
      await settleWorkerRun(svc, leased.lease, "succeeded", { counts: { test: 1 } });
    }

    expect(answers.map((a) => a.disposition)).toEqual(Array(6).fill("applied"));
    expect(answers.map((a) => [a.opened, a.escalated, a.notices])).toEqual([
      [0, 0, 0],
      [1, 0, 1],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      // At the new reserve: an escalation at the severity it held, applied and not mailed.
      [0, 1, 0],
    ]);
    const incidents = ownerRows<{ severity: string; facts: { levelPct?: number } }>(
      `SELECT severity, facts FROM public.monitoring_incidents WHERE microgrid_id = '${F.mgBatteryRule}'`,
    );
    expect(incidents).toEqual([expect.objectContaining({ severity: "critical", facts: expect.objectContaining({ levelPct: 10 }) })]);
  }, BATTERY_RUN_TIMEOUT_MS);

  /** A microgrid of A with a gateway and `count` consumption meters, inserted as a case's own. */
  async function meterMicrogrid(mg: string, edge: string, name: string, meter: (n: number) => string, count: number) {
    const svc = await serviceClient();
    await insertOrThrow(svc, "microgrids", { id: mg, community_id: F.communityA, name, currency: "UGX", timezone: "Africa/Kampala" });
    await insertOrThrow(svc, "edges", { id: edge, microgrid_id: mg, name: `${name} gateway`, openems_edge_id: `evaluate-${edge.slice(-2)}` });
    await insertOrThrow(
      svc,
      "devices",
      Array.from({ length: count }, (_, i) => ({ id: meter(i + 1), edge_id: edge, name: `Meter ${i + 1}`, device_type: "consumption_meter", openems_component_id: `meter${i + 10}` })),
    );
    return svc;
  }

  /** A meter voltage evaluation of a meter with no transition, as the job writes it. */
  const quietMeter = (device: string) =>
    evaluationToJson({
      detector: "meter-voltage",
      subjectEdgeId: null,
      subjectDeviceId: device,
      readEvaluatedAt: null,
      state: { open: null, run: null, lastAt: T, lastUsableAt: T, resolvedAt: null },
      transition: null,
    });

  it("applies a microgrid's 200 meters beside its site checks, and refuses more than 256 evaluations (#474, 20261213110000)", async () => {
    await meterMicrogrid(F.mgCap, F.edgeCap, "Evaluate MG cap", capMeter, 200);
    const labels = { microgridName: "Evaluate MG cap", timeZone: "Africa/Kampala" };
    const site = (detector: string) => ({ ...quietMeter(capMeter(1)), detector, subject_device_id: null });
    const two = [...Array.from({ length: 200 }, (_, i) => quietMeter(capMeter(i + 1))), site("meter-voltage"), site("gateway-offline")];
    // 257 evaluations of distinct (unknown) devices: refused by the cap before anything is read.
    const over = Array.from({ length: 257 }, (_, i) => quietMeter(`a4720000-0000-4000-80ff-${String(i).padStart(12, "0")}`));
    const r = leased<Record<string, unknown>>(
      [
        apply("two_hundred", { mg: F.mgCap, labels, evaluations: two }),
        counts("rows", `public.monitoring_detector_state WHERE microgrid_id = '${F.mgCap}'`),
        apply("over", { mg: F.mgCap, labels, evaluations: over }),
      ].join("\n"),
    );
    expect(r.two_hundred).toMatchObject({ disposition: "applied" });
    expect(r.rows).toBe(202);
    expect(r.over).toMatchObject({ ok: false, sqlstate: "22023", detail: "monitoring_apply_arguments" });
  });

  it("refuses a meter's transition that carries notice facts, rolling the microgrid back, and writes one with none as an incident that hands no notice over (#474, decision 10)", async () => {
    await meterMicrogrid(F.mgMeters, F.edgeMeters, "Evaluate MG meters", sagMeter, 40);
    const labels = { microgridName: "Evaluate MG meters", timeZone: "Africa/Kampala" };
    const incident = "a4720000-0000-4000-800c-000000000001";
    const facts = { voltageV: 200, levelV: 207, readings: 2 };
    const opened = (noticeFacts: Record<string, string | number> | null) =>
      evaluationToJson({
        detector: "meter-voltage",
        subjectEdgeId: null,
        subjectDeviceId: sagMeter(1),
        readEvaluatedAt: null,
        state: { open: { depth: 1, severity: "warn", openedAt: T + 2 * MIN, since: T }, run: null, lastAt: T + 2 * MIN, lastUsableAt: T + 2 * MIN, resolvedAt: null },
        transition: { kind: "opened", severity: "warn", at: T + 2 * MIN, since: T, facts, incidentId: incident, noticeFacts },
      });
    const withNotice = opened({ ...facts, microgridId: F.mgMeters, incidentId: incident, detector: "meter-voltage", subject: "site", startedAt: T, at: T + 2 * MIN });
    const withoutKey = opened(null);
    delete ((withoutKey.transition as Record<string, unknown>).notice_facts);
    // A summary (the site's) must still carry its notice's facts.
    const summaryWithout = { ...opened(null), subject_device_id: null };
    const r = leased<Record<string, unknown>>(
      [
        `  ${pluginRow(F.orgA, "notifying", true)};`,
        `  INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
           VALUES ('${managerA.userId}', '${F.orgA}', 'monitoring.incident', 'email', 'info') ON CONFLICT DO NOTHING;`,
        apply("with_notice", { mg: F.mgMeters, labels, evaluations: [quietMeter(sagMeter(2)), withNotice] }),
        apply("without_key", { mg: F.mgMeters, labels, evaluations: [withoutKey] }),
        apply("summary_without", { mg: F.mgMeters, labels, evaluations: [summaryWithout] }),
        counts("after_refusals", `public.monitoring_detector_state WHERE microgrid_id = '${F.mgMeters}'`),
        apply("null_notice", { mg: F.mgMeters, labels, evaluations: [opened(null)] }),
        val("incident", `SELECT jsonb_build_object('device', subject_device_id, 'facts', facts) FROM public.monitoring_incidents WHERE id = '${incident}'`),
        counts("notices", `public.notifying_notices WHERE source_id = '${incident}'`),
      ].join("\n"),
    );
    for (const name of ["with_notice", "without_key", "summary_without"]) {
      expect(r[name], name).toMatchObject({ ok: false, sqlstate: "22023", detail: "monitoring_apply_arguments" });
    }
    expect(r.after_refusals).toBe(0);
    expect(r.null_notice).toEqual({ disposition: "applied", opened: 1, escalated: 0, resolved: 0, unchecked: 0, notices: 0 });
    expect(r.incident).toEqual({ device: sagMeter(1), facts });
    expect(r.notices).toBe(0);
  });

  it("a sag across 40 meters opens 40 silent meter incidents and one summary, and mails three notices: opened, critical, resolved; the summary resolves with its count (#474)", async () => {
    const svc = await serviceClient();
    // The meters exist from the case before; this case writes the microgrid's rows for good.
    ownerExec(pluginRow(F.orgA, "notifying", true));
    ownerExec(
      `INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
       SELECT '${managerA.userId}', '${F.orgA}', 'monitoring.incident', 'email', 'warn'
        WHERE NOT EXISTS (SELECT 1 FROM public.notifying_subscriptions
                           WHERE user_id = '${managerA.userId}' AND org_id = '${F.orgA}' AND topic = 'monitoring.incident' AND channel = 'email')`,
    );
    const rule = { warnV: 207, criticalV: 196, restoreV: 216, confirmations: 2, quietMinutes: 5 };
    const set = await managerA.client.rpc("fn_monitoring_set_rule", { _microgrid_id: F.mgMeters, _detector: "meter-voltage", _enabled: true, _params: rule });
    expect(set.error).toBeNull();

    ownerExec(
      `UPDATE public.mgm_worker_runs r SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'
         FROM public.mgm_workers w WHERE w.id = r.worker_id AND w.job = 'monitoring-evaluate' AND r.outcome IS NULL`,
    );
    const leasedRun = await leaseWorkerRun(svc, "monitoring-evaluate");
    expect(leasedRun.status).toBe("leased");
    if (leasedRun.status !== "leased") return;
    const repository = createMonitoringWorkerRepository(svc, leasedRun.lease);
    const answers: { disposition: string; opened: number; escalated: number; resolved: number; notices: number }[] = [];
    const meters = Array.from({ length: 40 }, (_, i) => sagMeter(i + 1));
    let ids = 0;
    try {
      const start = Date.now();
      // Half the meters sag first, then all, then below critical, then back.
      const checks: ((i: number) => number)[] = [
        () => 230,
        (m) => (m < 20 ? 200 : 230),
        () => 200,
        () => 200,
        () => 190,
        () => 190,
        () => 220,
        () => 220,
      ];
      for (const [i, voltOf] of checks.entries()) {
        const at = start + i * 2 * MIN;
        const due = (await repository.due(200)).find((m) => m.microgridId === F.mgMeters);
        expect(due, `check ${i}`).toBeDefined();
        const plan = planEvaluation({
          microgridId: F.mgMeters,
          reading: { at, site: { readAt: at, gateways: [], grid: {}, battery: {}, meters: meters.map((deviceId, m) => ({ deviceId, voltageV: { value: voltOf(m), at } })) } },
          gatewayEdgeIds: [F.edgeMeters],
          meterDeviceIds: meters,
          conditions: due!.conditions,
          rules: due!.rules,
          detectors: [BUNDLED_DETECTORS["meter-voltage"]],
          newIncidentId: () => `a4720000-0000-4000-800d-${String(++ids).padStart(12, "0")}`,
        });
        for (const e of plan.evaluations) {
          if (e.transition?.noticeFacts) expect(IncidentNoticeFacts.safeParse(e.transition.noticeFacts).success, `notice ${i}`).toBe(true);
        }
        answers.push(
          (await repository.apply({ microgridId: F.mgMeters, turnedOnAt: due!.turnedOnAt, labels: due!.labels, evaluations: plan.evaluations })) as never,
        );
      }
    } finally {
      await settleWorkerRun(svc, leasedRun.lease, "succeeded", { counts: { test: 1 } });
    }

    expect(answers.every((a) => a.disposition === "applied")).toBe(true);
    const sum = (key: "opened" | "escalated" | "resolved" | "notices") => answers.reduce((n, a) => n + a[key], 0);
    // 40 meters and the summary each open and resolve; each meter escalates to critical once, and the
    // summary twice (20 more meters low at warn, then critical); only the summary's three are mailed.
    expect({ opened: sum("opened"), escalated: sum("escalated"), resolved: sum("resolved"), notices: sum("notices") }).toEqual({
      opened: 41,
      escalated: 42,
      resolved: 41,
      notices: 3,
    });
    const summary = ownerRows<{ id: string; severity: string; resolution: string; facts: Record<string, number> }>(
      `SELECT id, severity, resolution, facts FROM public.monitoring_incidents WHERE microgrid_id = '${F.mgMeters}' AND subject_device_id IS NULL`,
    );
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({ severity: "critical", resolution: "recovered" });
    expect(summary[0].facts).toMatchObject({ meters: 40, metersSilent: 0, restoreV: 216, readings: 2 });
    const notices = ownerRows<{ event: string; severity: string; facts: Record<string, unknown>; deliveries: number }>(
      `SELECT n.event, n.severity, n.facts, (SELECT count(*) FROM public.notifying_deliveries d WHERE d.notice_id = n.id)::int AS deliveries
         FROM public.notifying_notices n
         JOIN public.monitoring_incidents i ON i.id = n.source_id
        WHERE i.microgrid_id = '${F.mgMeters}' ORDER BY n.created_at, n.event`,
    );
    expect(notices.map((n) => [n.event, n.severity])).toEqual([
      ["opened", "warn"],
      ["escalated", "critical"],
      ["resolved", "critical"],
    ]);
    expect(notices[0].facts).toMatchObject({ detector: "meter-voltage", subject: "site", meters: 20 });
    expect(notices[1].facts).toMatchObject({ meters: 40, levelV: 196 });
    for (const n of notices) for (const meter of meters) expect(JSON.stringify(n.facts)).not.toContain(meter);
    expect(notices.every((n) => n.deliveries === 1)).toBe(true);
    const perMeter = ownerRows<{ n: number; severities: string[] }>(
      `SELECT count(*)::int AS n, array_agg(DISTINCT severity) AS severities FROM public.monitoring_incidents
        WHERE microgrid_id = '${F.mgMeters}' AND subject_device_id IS NOT NULL AND resolution = 'recovered'`,
    );
    expect(perMeter).toEqual([{ n: 40, severities: ["critical"] }]);
  }, 60_000);
});
