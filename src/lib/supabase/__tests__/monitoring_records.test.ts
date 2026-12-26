/**
 * monitoring_records.test.ts (migrations 20261209110000, 20261212180000 and 20261213100000)
 *
 * Monitoring's records (#471, MON 4; RFC #454 § 4.3, § 4.4, § 4.9, § 8),
 * against a live local Supabase:
 *   - definitions and privileges: the three tables' columns, row security,
 *     the one FOR SELECT policy through user_can_access_microgrid on the
 *     rules and on the incidents and none on the state, SELECT on those two
 *     the only privilege of any API role, nothing for anon, service_role or
 *     mgm_agent, no realtime; the two indexes that keep a condition single;
 *     the person-facing functions executable by authenticated alone, and the
 *     check functions and guards by no API role;
 *   - through the database API: direct writes refused to every API role;
 *     the person-facing functions refused to anon, the service role and an
 *     agent token; fn_monitoring_set_rule's refusals in order (forbidden
 *     before disabled, disabled before an unknown detector, the detector
 *     before its params), what it writes and records, and who reads it;
 *     fn_monitoring_health's answer and refusals; incidents and their health
 *     readable while the plugin is off, through composeMonitoringReader and
 *     not through composeMonitoring;
 *   - the check functions against the detectors' TypeScript: a table of
 *     params through checkParams and fn_monitoring_rule_params_error, and
 *     the facts each detector's transitions produce through
 *     fn_monitoring_incident_facts_error, a condition back inside the quiet
 *     period included;
 *   - inside an owner block that is never kept: the open-incident index
 *     (site-level conditions included), the subject and organization checks,
 *     the guards on all three tables, every state a condition back inside
 *     the quiet period passes through against the state's CHECKs, and the
 *     cascades from a deleted device, edge and person.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { composeMonitoring, composeMonitoringReader } from "@/lib/monitoring/compose";
import { batteryCharge } from "@/lib/monitoring/detectors/battery-charge";
import { batteryVoltage } from "@/lib/monitoring/detectors/battery-voltage";
import { gatewayOffline } from "@/lib/monitoring/detectors/gateway-offline";
import { gridOutage } from "@/lib/monitoring/detectors/grid-outage";
import { meterVoltage } from "@/lib/monitoring/detectors/meter-voltage";
import { BUNDLED_DETECTORS } from "@/lib/monitoring/registry";
import type { Detector, DetectorState, Facts, MonitoringReading, Transition } from "@/lib/monitoring/types";
import { T0, TICK, answered, meterVolts, play, playMeters, unreadable } from "@/lib/monitoring/__tests__/helpers";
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
  console.log("[monitoring_records] SKIP_RLS_TESTS=1 — skipping suite.");
}

const F = {
  orgA: "a4710000-0000-4000-8000-00000000000a",
  orgB: "a4710000-0000-4000-8000-00000000000b",
  communityA: "a4710000-0000-4000-8001-00000000000a",
  communityB: "a4710000-0000-4000-8001-00000000000b",
  mgA: "a4710000-0000-4000-8002-00000000000a",
  mgB: "a4710000-0000-4000-8002-00000000000b",
  edgeA: "a4710000-0000-4000-8003-00000000000a",
  edgeB: "a4710000-0000-4000-8003-00000000000b",
  deviceA: "a4710000-0000-4000-8004-00000000000a",
  tenantA: "a4710000-0000-4000-8005-00000000000a",
  incidentB: "a4710000-0000-4000-8006-00000000000b",
  unknownMg: "a4710000-0000-4000-80ff-000000000001",
};

const STAMP = Date.now();
const EMAIL = {
  managerA: `monitoring-mgr-a-${STAMP}@test.local`,
  managerB: `monitoring-mgr-b-${STAMP}@test.local`,
  superAdmin: `monitoring-sa-${STAMP}@test.local`,
  tenant: `monitoring-tenant-${STAMP}@test.local`,
  noRole: `monitoring-norole-${STAMP}@test.local`,
};

const GRID = { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 };
const GATEWAY = { confirmations: 3, quietMinutes: 30 };
const CHARGE = { levelsPct: [60, 40, 30], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 2, quietMinutes: 30 };
const PACK = { warnV: 48, criticalV: 46, cutoffV: 44, confirmations: 3, quietMinutes: 30 };

let managerA: TestUser;
let managerB: TestUser;
let superAdmin: TestUser;
let tenantUser: TestUser;
let noRole: TestUser;

// ── Helpers ─────────────────────────────────────────────────────────────

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[monitoring_records] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

function ownerExec(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[monitoring_records] owner statement failed: ${result.output}`);
}

/**
 * Runs PL/pgSQL as the owner in a block that always ends by raising its
 * report (so nothing it did is kept), and returns the report. `body` adds to
 * `v_res` through `step` and `val`.
 */
function ownerReport<T>(body: string): T {
  const result = runAsDatabaseOwner(
    [
      "DO $report$",
      "DECLARE v_res jsonb := '{}'; v_state text; v_detail text; v_con text; v_msg text;",
      "BEGIN",
      body,
      "  RESET ROLE;",
      "  RAISE EXCEPTION 'REPORT|%', v_res;",
      "END",
      "$report$",
    ].join("\n"),
  );
  const match = /REPORT\|(.*)/.exec(result.output);
  if (!match) throw new Error(`[monitoring_records] owner report failed: ${result.output}`);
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

/** PL/pgSQL that records the value of `expr` in `v_res` under `name`. */
function val(name: string, expr: string): string {
  return `  v_res := v_res || jsonb_build_object('${name}', to_jsonb((${expr})));`;
}

/** A JSON value as an SQL jsonb literal, dollar-quoted so no character in it needs escaping. */
const jsonb = (text: string) => `$j$${text}$j$::jsonb`;

/** An incident row as SQL VALUES for the columns INCIDENT_COLUMNS lists. */
const INCIDENT_COLUMNS = "id, org_id, microgrid_id, detector, subject_edge_id, subject_device_id, severity, started_at, opened_at, facts";
function incident(o: {
  id: string;
  org?: string;
  mg?: string;
  detector?: string;
  edge?: string | null;
  device?: string | null;
  severity?: string;
  facts?: string;
}): string {
  const q = (v: string | null | undefined) => (v ? `'${v}'` : "NULL");
  return `INSERT INTO public.monitoring_incidents (${INCIDENT_COLUMNS}) VALUES ('${o.id}', '${o.org ?? F.orgA}', '${o.mg ?? F.mgA}', '${o.detector ?? "grid-outage"}', ${q(o.edge)}, ${q(o.device)}, '${o.severity ?? "warn"}', now() - interval '10 minutes', now() - interval '5 minutes', ${jsonb(o.facts ?? '{"voltageV": 0, "floorV": 50, "readings": 3}')})`;
}

/** Every state and transition `readings` produce, evaluated in order at the site. */
function playEach<P>(detector: Detector<P>, params: P, readings: MonitoringReading[]) {
  const states: DetectorState[] = [];
  const transitions: Transition[] = [];
  let state: DetectorState | null = null;
  for (const reading of readings) {
    const result = detector.evaluate({ reading, subject: { kind: "site" }, state, params });
    state = result.state;
    states.push(result.state);
    if (result.transition) transitions.push(result.transition);
  }
  return { states, transitions };
}

/**
 * A condition that returns right after it resolved and stays through the
 * whole quiet period of 30 minutes, a reading every TICK, for each detector
 * the database accepts: the run held back keeps extending until the quiet
 * period ends, and what it stores and reports must stay inside both CHECKs.
 */
function quietReturn(confirmations: number) {
  const at = (i: number) => T0 + i * TICK;
  const quietReadings = (30 * 60_000) / TICK + 1;
  const sequence = (down: (t: number) => MonitoringReading, up: (t: number) => MonitoringReading) => [
    ...Array.from({ length: confirmations }, (_, i) => down(at(i))),
    ...Array.from({ length: confirmations }, (_, i) => up(at(confirmations + i))),
    ...Array.from({ length: quietReadings }, (_, i) => down(at(2 * confirmations + i))),
  ];
  const grid = (volts: number) => (t: number) => answered(t, { grid: { l1: { value: volts, at: t } } });
  const soc = (pct: number) => (t: number) => answered(t, { battery: { socPct: { value: pct, at: t } } });
  const pack = (volts: number, direction: "charging" | "idle") => (t: number) =>
    answered(t, { battery: { voltageV: { value: volts, at: t }, powerW: { value: direction === "charging" ? -500 : 0, at: t, direction } } });
  return [
    {
      detector: "gateway-offline",
      ...playEach(gatewayOffline, { confirmations, quietMinutes: 30 }, sequence(unreadable, (t) => answered(t))),
    },
    {
      detector: "grid-outage",
      ...playEach(gridOutage, { floorV: 50, restoreV: 100, confirmations, quietMinutes: 30 }, sequence(grid(0), grid(230))),
    },
    {
      detector: "battery-charge",
      ...playEach(batteryCharge, { levelsPct: [40, 30], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations, quietMinutes: 30 }, sequence(soc(15), soc(80))),
    },
    {
      detector: "battery-voltage",
      ...playEach(batteryVoltage, { warnV: 48, criticalV: 46, cutoffV: 44, confirmations, quietMinutes: 30 }, sequence(pack(45, "idle"), pack(53, "charging"))),
    },
  ];
}

/** A state row as SQL, evaluated and attempted now. */
function stateRow(o: { id: string; mg?: string; detector?: string; edge?: string | null; device?: string | null }): string {
  const q = (v: string | null | undefined) => (v ? `'${v}'` : "NULL");
  return `INSERT INTO public.monitoring_detector_state (id, microgrid_id, detector, subject_edge_id, subject_device_id, last_evaluated_at, last_attempt_at) VALUES ('${o.id}', '${o.mg ?? F.mgA}', '${o.detector ?? "gateway-offline"}', ${q(o.edge)}, ${q(o.device)}, now(), now())`;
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
  if (error) throw new Error(`[monitoring_records] fixture insert failed on ${table}: ${error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: Object.values(EMAIL) });
}

const TABLES = ["monitoring_rules", "monitoring_detector_state", "monitoring_incidents"] as const;
const READABLE = ["monitoring_rules", "monitoring_incidents"];

const COLUMNS: Record<(typeof TABLES)[number], string[]> = {
  monitoring_rules: ["id", "microgrid_id", "detector", "enabled", "params", "created_at", "updated_at", "updated_by"],
  monitoring_detector_state: [
    "id",
    "microgrid_id",
    "detector",
    "subject_edge_id",
    "subject_device_id",
    "open_depth",
    "open_severity",
    "open_opened_at",
    "open_since",
    "run_toward",
    "run_count",
    "run_depth",
    "run_since",
    "last_reading_at",
    "last_usable_at",
    "resolved_at",
    "last_evaluated_at",
    "last_attempt_at",
  ],
  monitoring_incidents: [
    "id",
    "org_id",
    "microgrid_id",
    "detector",
    "subject_edge_id",
    "subject_device_id",
    "severity",
    "started_at",
    "opened_at",
    "escalated_at",
    "resolved_at",
    "resolution",
    "facts",
  ],
};

const GUARDS: Record<(typeof TABLES)[number], string> = {
  monitoring_rules: "fn_monitoring_rules_guard_update",
  monitoring_detector_state: "fn_monitoring_detector_state_guard_update",
  monitoring_incidents: "fn_monitoring_incidents_guard_update",
};

/** The columns a guard lets change, which its body names as such; every other column it compares. */
const MAY_CHANGE: Record<(typeof TABLES)[number], string[]> = {
  monitoring_rules: ["enabled", "params", "updated_at", "updated_by"],
  monitoring_detector_state: [
    "open_depth",
    "open_severity",
    "open_opened_at",
    "open_since",
    "run_toward",
    "run_count",
    "run_depth",
    "run_since",
    "last_reading_at",
    "last_usable_at",
    "resolved_at",
    "last_evaluated_at",
    "last_attempt_at",
  ],
  monitoring_incidents: [],
};

const PERSON_FUNCTIONS = ["fn_monitoring_coverage", "fn_monitoring_health", "fn_monitoring_set_rule"];
/**
 * The monitoring-evaluate job's functions (20261209140000), which
 * monitoring_evaluate.test.ts pins: left out here, since they are granted to
 * service_role.
 */
const WORKER_FUNCTIONS = [
  "fn_monitoring_apply",
  "fn_monitoring_due",
  "fn_monitoring_evaluate_tick",
  "fn_monitoring_mark_attempt",
  "fn_monitoring_retain",
  "fn_monitoring_turned_on_at",
];
const CLOSED_FUNCTIONS = [
  "fn_monitoring_detector_state_guard_insert",
  "fn_monitoring_detector_state_guard_update",
  "fn_monitoring_incident_facts_error",
  "fn_monitoring_incidents_guard_insert",
  "fn_monitoring_incidents_guard_update",
  "fn_monitoring_number_problem",
  "fn_monitoring_rule_params_error",
  "fn_monitoring_rules_guard_update",
  "fn_monitoring_subject_on_microgrid",
];

const setRule = (client: SupabaseClient, mg: string, detector: string, params: unknown, enabled = true) =>
  client.rpc("fn_monitoring_set_rule", { _microgrid_id: mg, _detector: detector, _enabled: enabled, _params: params as never });

/**
 * fn_monitoring_set_rule with `paramsJson` placed in the request body as
 * written, so a number such as 3.0 reaches PostgREST and Postgres as typed
 * (supabase-js would send JSON.stringify's text, which writes 3.0 as 3).
 */
async function setRuleRaw(who: TestUser, mg: string, detector: string, enabled: boolean, paramsJson: string) {
  const body = `{"_microgrid_id": "${mg}", "_detector": "${detector}", "_enabled": ${enabled}, "_params": ${paramsJson}}`;
  const response = await fetch(`${LOCAL_SUPABASE_URL}/rest/v1/rpc/fn_monitoring_set_rule`, {
    method: "POST",
    headers: { apikey: testAnonKey()!, Authorization: `Bearer ${who.jwt}`, "Content-Type": "application/json" },
    body,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

desc("20261209110000_monitoring_records.sql and 20261212180000_monitoring_surface.sql", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: F.orgA, name: "Monitoring Org A" },
      { id: F.orgB, name: "Monitoring Org B" },
    ]);
    await insertOrThrow(svc, "communities", [
      { id: F.communityA, org_id: F.orgA, name: "Monitoring Comm A" },
      { id: F.communityB, org_id: F.orgB, name: "Monitoring Comm B" },
    ]);
    await insertOrThrow(svc, "microgrids", [
      { id: F.mgA, community_id: F.communityA, name: "Monitoring MG A", currency: "UGX", timezone: "Africa/Kampala" },
      { id: F.mgB, community_id: F.communityB, name: "Monitoring MG B", currency: "UGX", timezone: "Africa/Kampala" },
    ]);
    await insertOrThrow(svc, "edges", [
      { id: F.edgeA, microgrid_id: F.mgA, name: "Monitoring edge A", openems_edge_id: "monitoring-edge-a" },
      { id: F.edgeB, microgrid_id: F.mgB, name: "Monitoring edge B", openems_edge_id: "monitoring-edge-b" },
    ]);
    await insertOrThrow(svc, "devices", {
      id: F.deviceA,
      edge_id: F.edgeA,
      name: "Monitoring meter A",
      device_type: "consumption_meter",
      openems_component_id: "meter10",
    });
    await insertOrThrow(svc, "tenants", {
      id: F.tenantA,
      microgrid_id: F.mgA,
      display_name: "Monitoring Tenant",
      primary_phone: "+256700000471",
    });
    // Monitoring on for A; B has no row, so it is off (the plugin's default).
    await insertOrThrow(svc, "mgm_plugins", { org_id: F.orgA, plugin_name: "monitoring", version: "0.1.0", enabled: true });

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: F.orgB });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: F.tenantA });
    noRole = await createTestUser({ email: EMAIL.noRole, role: null });

    // A resolved incident and a state row in B, where Monitoring is off: what
    // stays readable while the plugin is off. No API role writes these
    // tables, so the owner does; both go with B by cascade.
    ownerExec(
      `DO $$ BEGIN
         ${incident({ id: F.incidentB, org: F.orgB, mg: F.mgB, detector: "gateway-offline", edge: F.edgeB, severity: "critical", facts: '{"readings": 3}' })};
         UPDATE public.monitoring_incidents SET resolved_at = now(), resolution = 'recovered',
                facts = '{"readings": 3, "durationMs": 600000}' WHERE id = '${F.incidentB}';
         INSERT INTO public.monitoring_detector_state (microgrid_id, detector, subject_edge_id, last_evaluated_at, last_attempt_at)
           VALUES ('${F.mgB}', 'gateway-offline', '${F.edgeB}', '2026-12-09T10:00:00Z', '2026-12-09T10:02:00Z');
       END $$`,
    );
  }, 180_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── Definitions and privileges ─────────────────────────────────────────

  it("pins each table's columns", () => {
    for (const table of TABLES) {
      const columns = ownerRows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = '${table}' ORDER BY ordinal_position`,
      ).map((r) => r.column_name);
      expect(columns, table).toEqual(COLUMNS[table]);
    }
  });

  it("each guard compares every pinned column of its table, and the five triggers are the only ones", () => {
    for (const table of TABLES) {
      const def = ownerRows<{ def: string }>(`SELECT pg_get_functiondef('public.${GUARDS[table]}()'::regprocedure) AS def`)[0].def;
      for (const column of COLUMNS[table]) {
        if (MAY_CHANGE[table].includes(column)) {
          expect(def, `${GUARDS[table]} ${column}`).toMatch(new RegExp(`--[^\n]*\\b${column}\\b[^\n]*may change`));
          expect(def, `${GUARDS[table]} ${column}`).not.toContain(`NEW.${column} IS DISTINCT FROM OLD.${column}`);
        } else {
          expect(def, `${GUARDS[table]} ${column}`).toContain(`NEW.${column} IS DISTINCT FROM OLD.${column}`);
        }
      }
    }
    const triggers = ownerRows<{ table: string; name: string; def: string }>(
      `SELECT c.relname AS table, t.tgname AS name, pg_get_triggerdef(t.oid) AS def FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND c.relname IN (${TABLES.map((t) => `'${t}'`).join(", ")}) ORDER BY 1, 2`,
    );
    expect(triggers.map((t) => [t.table, t.name])).toEqual([
      ["monitoring_detector_state", "trg_monitoring_detector_state_guard_insert"],
      ["monitoring_detector_state", "trg_monitoring_detector_state_guard_update"],
      ["monitoring_incidents", "trg_monitoring_incidents_guard_insert"],
      ["monitoring_incidents", "trg_monitoring_incidents_guard_update"],
      ["monitoring_rules", "trg_monitoring_rules_guard_update"],
    ]);
    for (const t of triggers) {
      expect(t.def, t.name).toMatch(t.name.endsWith("_insert") ? /BEFORE INSERT ON public\.\w+ FOR EACH ROW/ : /BEFORE UPDATE ON public\.\w+ FOR EACH ROW/);
    }
  });

  it("row security is on (not forced) on all three; one FOR SELECT policy through user_can_access_microgrid on the rules and the incidents, none on the state; none in supabase_realtime", () => {
    const tables = ownerRows<{ name: string; rls: boolean; forced: boolean }>(
      `SELECT relname AS name, relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname IN (${TABLES.map((t) => `'${t}'`).join(", ")}) ORDER BY 1`,
    );
    expect(tables).toEqual([...TABLES].sort().map((name) => ({ name, rls: true, forced: false })));
    const policies = ownerRows<{ table: string; name: string; cmd: string; roles: string; permissive: string; qual: string; with_check: string | null }>(
      `SELECT tablename AS table, policyname AS name, cmd, roles::text AS roles, permissive, qual, with_check FROM pg_policies
        WHERE schemaname = 'public' AND tablename IN (${TABLES.map((t) => `'${t}'`).join(", ")}) ORDER BY 1`,
    );
    expect(policies).toEqual([
      {
        table: "monitoring_incidents",
        name: "Staff can read the incidents of microgrids they can access",
        cmd: "SELECT",
        roles: "{authenticated}",
        permissive: "PERMISSIVE",
        qual: "user_can_access_microgrid(microgrid_id)",
        with_check: null,
      },
      {
        table: "monitoring_rules",
        name: "Staff can read monitoring rules of microgrids they can access",
        cmd: "SELECT",
        roles: "{authenticated}",
        permissive: "PERMISSIVE",
        qual: "user_can_access_microgrid(microgrid_id)",
        with_check: null,
      },
    ]);
    expect(
      ownerRows(
        `SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename IN (${TABLES.map((t) => `'${t}'`).join(", ")})`,
      ),
    ).toEqual([]);
  });

  it("authenticated holds SELECT on the rules and the incidents alone; service_role, anon and mgm_agent hold nothing; no column grant reopens a write", () => {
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
      const expected = row.privilege === "SELECT" && row.role === "authenticated" && READABLE.includes(row.table);
      expect(row.held, `${row.role} ${row.privilege} ${row.table}`).toBe(expected);
    }
    const columns = ownerRows<{ writes: boolean; others_read: boolean }>(
      `SELECT bool_or(has_any_column_privilege(r, 'public.' || t, 'INSERT, UPDATE, REFERENCES')) AS writes,
              bool_or((r <> 'authenticated' OR t = 'monitoring_detector_state') AND has_any_column_privilege(r, 'public.' || t, 'SELECT')) AS others_read
         FROM unnest(ARRAY[${TABLES.map((t) => `'${t}'`).join(", ")}]) AS t,
              unnest(ARRAY[${roles.map((r) => `'${r}'`).join(", ")}]) AS r`,
    );
    expect(columns).toEqual([{ writes: false, others_read: false }]);
  });

  it("the person-facing functions are SECURITY DEFINER and executable by authenticated alone; the check functions and guards by no API role", () => {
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
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'fn_monitoring%'
          AND p.proname <> ALL (ARRAY[${WORKER_FUNCTIONS.map((f) => `'${f}'`).join(", ")}])
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.fn)).toEqual([...PERSON_FUNCTIONS, ...CLOSED_FUNCTIONS].sort());
    for (const row of rows) {
      const person = PERSON_FUNCTIONS.includes(row.fn);
      expect(row, row.fn).toEqual({
        fn: row.fn,
        definer: person,
        owner: "postgres",
        config: '{"search_path=public, pg_temp"}',
        authenticated: person,
        anon: false,
        service_role: false,
        mgm_agent: false,
        public: false,
      });
    }
  });

  it("keeps one state row per microgrid, detector and subject, and one open incident per condition, NULL subjects included", () => {
    const indexes = ownerRows<{ name: string; def: string }>(
      `SELECT indexname AS name, indexdef AS def FROM pg_indexes
        WHERE schemaname = 'public' AND indexname IN ('monitoring_detector_state_subject_key', 'monitoring_incidents_open_key') ORDER BY 1`,
    );
    expect(indexes).toEqual([
      {
        name: "monitoring_detector_state_subject_key",
        def: "CREATE UNIQUE INDEX monitoring_detector_state_subject_key ON public.monitoring_detector_state USING btree (microgrid_id, detector, subject_edge_id, subject_device_id) NULLS NOT DISTINCT",
      },
      {
        name: "monitoring_incidents_open_key",
        def: "CREATE UNIQUE INDEX monitoring_incidents_open_key ON public.monitoring_incidents USING btree (microgrid_id, detector, subject_edge_id, subject_device_id) NULLS NOT DISTINCT WHERE (resolved_at IS NULL)",
      },
    ]);
  });

  // ── Through the database API ───────────────────────────────────────────

  it("no API role can insert, update or delete a row of any of the three tables", async () => {
    const svc = await serviceClient();
    const writers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["org manager", managerA.client],
      ["super admin", superAdmin.client],
      ["service_role", svc],
    ];
    const rowOf: Record<(typeof TABLES)[number], Record<string, unknown>> = {
      monitoring_rules: { microgrid_id: F.mgA, detector: "grid-outage", enabled: true, params: GRID },
      monitoring_detector_state: { microgrid_id: F.mgA, detector: "grid-outage", last_evaluated_at: "2026-12-09T10:00:00Z", last_attempt_at: "2026-12-09T10:00:00Z" },
      monitoring_incidents: { org_id: F.orgA, microgrid_id: F.mgA, detector: "grid-outage", severity: "warn", started_at: "2026-12-09T10:00:00Z", opened_at: "2026-12-09T10:00:00Z", facts: { voltageV: 0, floorV: 50, readings: 3 } },
    };
    for (const [who, client] of writers) {
      for (const table of TABLES) {
        const ins = await client.from(table).insert(rowOf[table]);
        expectApiRoleRefused(ins.error, `${who} insert ${table}`);
        const upd = await client.from(table).update({ microgrid_id: F.mgB }).eq("microgrid_id", F.mgA);
        expectApiRoleRefused(upd.error, `${who} update ${table}`);
        const del = await client.from(table).delete().eq("microgrid_id", F.mgB);
        expectApiRoleRefused(del.error, `${who} delete ${table}`);
      }
    }
  });

  it("anon, the service role and an agent token are refused the person-facing functions, and every API role the check functions", async () => {
    const callers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["service_role", await serviceClient()],
      ["agent", clientAs(await mintAgentJwt(managerA.userId))],
    ];
    for (const [who, client] of callers) {
      expectApiRoleRefused((await setRule(client, F.mgA, "grid-outage", GRID)).error, `${who} fn_monitoring_set_rule`);
      expectApiRoleRefused((await client.rpc("fn_monitoring_health", { _org_id: F.orgA })).error, `${who} fn_monitoring_health`);
      expectApiRoleRefused((await client.rpc("fn_monitoring_coverage", { _microgrid_id: F.mgA })).error, `${who} fn_monitoring_coverage`);
    }
    for (const [who, client] of [...callers, ["org manager", managerA.client] as [string, SupabaseClient]]) {
      const params = await client.rpc("fn_monitoring_rule_params_error", { _detector: "grid-outage", _params: GRID });
      expectApiRoleRefused(params.error, `${who} fn_monitoring_rule_params_error`);
      const facts = await client.rpc("fn_monitoring_incident_facts_error", { _detector: "grid-outage", _facts: {} });
      expectApiRoleRefused(facts.error, `${who} fn_monitoring_incident_facts_error`);
    }
  });

  it("fn_monitoring_set_rule refuses in order: arguments, then no access, then Monitoring off, then the detector, then its params", async () => {
    const detail = async (answer: PromiseLike<{ error: { details?: string | null; hint?: string | null } | null }>) => (await answer).error;
    expect((await detail(setRule(managerA.client, F.mgA, "grid-outage", [1])))?.details).toBe("monitoring_arguments");
    // Not staff of A's microgrid, before the plugin is asked: B's manager, a tenant of A, a person with no role.
    for (const user of [managerB, tenantUser, noRole]) {
      expect((await detail(setRule(user.client, F.mgA, "grid-outage", GRID)))?.details, user.userId).toBe("monitoring_forbidden");
    }
    // An unknown microgrid gets the same answer, a super admin's included.
    expect((await detail(setRule(superAdmin.client, F.unknownMg, "grid-outage", GRID)))?.details).toBe("monitoring_forbidden");
    // Staff of B, where Monitoring is off, whatever the detector or params.
    expect((await detail(setRule(managerB.client, F.mgB, "battery-charge", { x: 1 })))?.details).toBe("monitoring_disabled");
    expect((await detail(setRule(superAdmin.client, F.mgB, "grid-outage", GRID)))?.details).toBe("monitoring_disabled");
    // Staff of A: a detector no registry holds is not accepted.
    for (const detector of ["no-such-detector"]) {
      expect((await detail(setRule(managerA.client, F.mgA, detector, GRID)))?.details, detector).toBe("monitoring_detector_unknown");
    }
    const params = await detail(setRule(managerA.client, F.mgA, "grid-outage", { ...GRID, restoreV: 50 }));
    expect(params).toMatchObject({ details: "monitoring_params_invalid", hint: "restoreV:order" });
    // battery-charge is accepted (20261213100000), its levels judged in its own words.
    const levels = await detail(setRule(managerA.client, F.mgA, "battery-charge", { ...CHARGE, levelsPct: [30, 40] }));
    expect(levels).toMatchObject({ details: "monitoring_params_invalid", hint: "levelsPct:order" });
    const volts = await detail(setRule(managerA.client, F.mgA, "battery-voltage", { ...PACK, criticalV: 44 }));
    expect(volts).toMatchObject({ details: "monitoring_params_invalid", hint: "criticalV:cannot_fire" });
    // meter-voltage is accepted (20261213110000), its 20 V floor judged in its own words.
    const meters = await detail(setRule(managerA.client, F.mgA, "meter-voltage", { warnV: 30, criticalV: 15, restoreV: 40, confirmations: 3, quietMinutes: 30 }));
    expect(meters).toMatchObject({ details: "monitoring_params_invalid", hint: "criticalV:cannot_fire" });
    expect(ownerRows(`SELECT 1 FROM public.monitoring_rules WHERE microgrid_id IN ('${F.mgA}', '${F.mgB}')`)).toEqual([]);
  });

  it("fn_monitoring_set_rule writes one rule per microgrid and detector, records who and when, and staff of the microgrid alone read it", async () => {
    const first = await setRule(managerA.client, F.mgA, "grid-outage", GRID);
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ microgrid_id: F.mgA, detector: "grid-outage", enabled: true, params: GRID, updated_by: managerA.userId });
    const again = await setRule(superAdmin.client, F.mgA, "grid-outage", { ...GRID, floorV: 40 }, false);
    expect(again.error).toBeNull();
    expect(again.data).toMatchObject({ id: first.data.id, enabled: false, params: { ...GRID, floorV: 40 }, updated_by: superAdmin.userId });
    expect(again.data.updated_at >= first.data.updated_at).toBe(true);
    expect(again.data.created_at).toBe(first.data.created_at);
    expect((await setRule(managerA.client, F.mgA, "gateway-offline", GATEWAY)).error).toBeNull();
    const charge = await setRule(managerA.client, F.mgA, "battery-charge", CHARGE);
    expect(charge.error).toBeNull();
    expect(charge.data).toMatchObject({ detector: "battery-charge", enabled: true, params: CHARGE });

    const read = async (client: SupabaseClient) =>
      (await client.from("monitoring_rules").select("detector").eq("microgrid_id", F.mgA).order("detector")).data?.map((r) => r.detector);
    expect(await read(managerA.client)).toEqual(["battery-charge", "gateway-offline", "grid-outage"]);
    expect(await read(superAdmin.client)).toEqual(["battery-charge", "gateway-offline", "grid-outage"]);
    for (const user of [managerB, tenantUser, noRole]) expect(await read(user.client), user.userId).toEqual([]);
    const agent = await clientAs(await mintAgentJwt(managerA.userId)).from("monitoring_rules").select("id");
    expectApiRoleRefused(agent.error, "agent reads monitoring_rules");
  });

  it("fn_monitoring_set_rule leaves a rule set again with what it holds as it is (20261212180000), and changes one that differs", async () => {
    // The grid-outage rule of A as the test above left it: off, floor 40, set by the super admin.
    const before = ownerRows<{ updated_at: string; updated_by: string; params: unknown; params_text: string; enabled: boolean }>(
      `SELECT updated_at, updated_by, params, params::text AS params_text, enabled FROM public.monitoring_rules WHERE microgrid_id = '${F.mgA}' AND detector = 'grid-outage'`,
    )[0];
    expect(before).toMatchObject({ enabled: false, updated_by: superAdmin.userId });
    expect(before.params_text).toMatch(/"confirmations": 3[,}]/);
    // The same flag and params, keys in another order and numbers written another way ('3.0' where '3' is stored).
    // Sent as raw JSON: JSON.stringify would write 3.0 as 3 before it left the test, so only the raw text reaches
    // Postgres as a jsonb that differs in text and is equal in value. Nothing changes, not even who.
    const sameText = '{"quietMinutes": 30, "confirmations": 3.0, "restoreV": 100.0, "floorV": 40}';
    const same = await setRuleRaw(managerA, F.mgA, "grid-outage", false, sameText);
    expect(same.status).toBe(200);
    expect(same.body).toMatchObject({ enabled: false, updated_by: superAdmin.userId });
    const after = ownerRows<{ updated_at: string; updated_by: string; params_text: string }>(
      `SELECT updated_at, updated_by, params::text AS params_text FROM public.monitoring_rules WHERE microgrid_id = '${F.mgA}' AND detector = 'grid-outage'`,
    )[0];
    expect(after).toEqual({ updated_at: before.updated_at, updated_by: before.updated_by, params_text: before.params_text });
    // A different flag is a change, recorded as the caller's. The same raw params are stored as sent, '3.0'
    // included, which shows the call above reached the function with '3.0' and not a '3' rewritten on the way.
    const changed = await setRuleRaw(managerA, F.mgA, "grid-outage", true, sameText);
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ enabled: true, updated_by: managerA.userId });
    const stored = ownerRows<{ params_text: string }>(
      `SELECT params::text AS params_text FROM public.monitoring_rules WHERE microgrid_id = '${F.mgA}' AND detector = 'grid-outage'`,
    )[0];
    expect(stored.params_text).toMatch(/"confirmations": 3\.0[,}]/);
    // So is different params with the same flag.
    const params = await setRule(managerA.client, F.mgA, "grid-outage", GRID, true);
    expect(params.data).toMatchObject({ enabled: true, params: GRID, updated_by: managerA.userId });
    // Every refusal still comes first: an identical call where Monitoring is off is refused, not answered with a row.
    expect((await setRule(superAdmin.client, F.mgB, "grid-outage", GRID)).error?.details).toBe("monitoring_disabled");
  });

  it("fn_monitoring_health answers staff of the organization with each microgrid's times, asking no plugin, and refuses anyone else", async () => {
    const a = await managerA.client.rpc("fn_monitoring_health", { _org_id: F.orgA });
    expect(a).toMatchObject({ error: null, data: [{ microgrid_id: F.mgA, last_evaluated_at: null, last_attempt_at: null }] });
    // B has Monitoring off: the read asks no plugin.
    for (const client of [managerB.client, superAdmin.client]) {
      const b = await client.rpc("fn_monitoring_health", { _org_id: F.orgB });
      expect(b.error).toBeNull();
      expect(b.data).toHaveLength(1);
      expect(b.data[0].microgrid_id).toBe(F.mgB);
      expect(new Date(b.data[0].last_evaluated_at).toISOString()).toBe("2026-12-09T10:00:00.000Z");
      expect(new Date(b.data[0].last_attempt_at).toISOString()).toBe("2026-12-09T10:02:00.000Z");
      expect(Object.keys(b.data[0]).sort()).toEqual(["last_attempt_at", "last_evaluated_at", "microgrid_id"]);
    }
    for (const user of [managerB, tenantUser, noRole]) {
      expect((await user.client.rpc("fn_monitoring_health", { _org_id: F.orgA })).error?.details).toBe("monitoring_forbidden");
    }
  });

  it("fn_monitoring_health takes the last attempt from MON 5's attempts row, for a microgrid with no evaluation too, and sets aside times from before Monitoring was last turned on", async () => {
    const iso = (t: string | null) => (t === null ? null : new Date(t).toISOString());
    const health = async (client: SupabaseClient, org: string) => {
      const { data, error } = await client.rpc("fn_monitoring_health", { _org_id: org });
      expect(error).toBeNull();
      expect(data).toHaveLength(1);
      return { evaluated: iso(data[0].last_evaluated_at), attempted: iso(data[0].last_attempt_at) };
    };
    // What MON 5's job stamps (20261209140000 header item 4c): A was tried
    // and never evaluated, so it has an attempts row and no state row; B's
    // attempts row is later than its state rows' attempt. The owner writes
    // them, as no API role may.
    ownerExec(
      `INSERT INTO public.monitoring_microgrid_attempts (microgrid_id, last_attempt_at)
         VALUES ('${F.mgA}', '2026-12-09T11:00:00Z'), ('${F.mgB}', '2026-12-09T10:05:00Z')`,
    );
    try {
      expect(await health(managerA.client, F.orgA)).toEqual({ evaluated: null, attempted: "2026-12-09T11:00:00.000Z" });
      expect(await health(managerB.client, F.orgB)).toEqual({
        evaluated: "2026-12-09T10:00:00.000Z",
        attempted: "2026-12-09T10:05:00.000Z",
      });

      // Monitoring turned on again for A after that attempt, as
      // fn_mgm_set_plugin_enabled records it: the attempt is set aside, so
      // the watcher reads A as not checked yet, not as failing.
      ownerExec(
        `INSERT INTO public.mgm_plugin_audit_log (org_id, plugin_name, action, previous_enabled, new_enabled, created_at)
           VALUES ('${F.orgA}', 'monitoring', 'enabled', false, true, '2026-12-09T11:30:00Z'),
                  ('${F.orgB}', 'monitoring', 'enabled', false, true, '2026-12-09T10:01:00Z')`,
      );
      expect(await health(managerA.client, F.orgA)).toEqual({ evaluated: null, attempted: null });
      // An attempt since then counts again.
      ownerExec(`UPDATE public.monitoring_microgrid_attempts SET last_attempt_at = '2026-12-09T12:00:00Z' WHERE microgrid_id = '${F.mgA}'`);
      expect(await health(managerA.client, F.orgA)).toEqual({ evaluated: null, attempted: "2026-12-09T12:00:00.000Z" });
      // B, off now, was last turned on between its evaluation and its last
      // attempt: the evaluation is set aside and the attempt kept.
      expect(await health(managerB.client, F.orgB)).toEqual({ evaluated: null, attempted: "2026-12-09T10:05:00.000Z" });
    } finally {
      ownerExec(`DELETE FROM public.monitoring_microgrid_attempts WHERE microgrid_id IN ('${F.mgA}', '${F.mgB}')`);
      ownerExec(`DELETE FROM public.mgm_plugin_audit_log WHERE org_id IN ('${F.orgA}', '${F.orgB}') AND plugin_name = 'monitoring'`);
    }
  });

  it("fn_monitoring_coverage answers staff of the microgrid with counts and times per detector, asking no plugin, setting aside rows from before Monitoring was last turned on, and refuses anyone else (20261213100000)", async () => {
    const iso = (t: string | null) => (t === null ? null : new Date(t).toISOString());
    const coverage = async (client: SupabaseClient, mg: string) => {
      const { data, error } = await client.rpc("fn_monitoring_coverage", { _microgrid_id: mg });
      expect(error).toBeNull();
      return (data as Record<string, unknown>[]).map((row) => ({ ...row, last_reading_at: iso(row.last_reading_at as string | null), last_usable_at: iso(row.last_usable_at as string | null) }));
    };
    // What the job stores for A: a battery-voltage site row read but never usable, and gateway-offline's
    // site row and gateway row, the site usable. The owner writes them, as no API role may.
    ownerExec(
      `INSERT INTO public.monitoring_detector_state (microgrid_id, detector, subject_edge_id, last_reading_at, last_usable_at, last_evaluated_at, last_attempt_at)
         VALUES ('${F.mgA}', 'battery-voltage', NULL, '2026-12-09T11:40:00Z', NULL, '2026-12-09T11:40:00Z', '2026-12-09T11:40:00Z'),
                ('${F.mgA}', 'gateway-offline', NULL, '2026-12-09T11:40:00Z', '2026-12-09T11:38:00Z', '2026-12-09T11:40:00Z', '2026-12-09T11:40:00Z'),
                ('${F.mgA}', 'gateway-offline', '${F.edgeA}', '2026-12-09T11:40:00Z', NULL, '2026-12-09T11:40:00Z', '2026-12-09T11:40:00Z')`,
    );
    try {
      const expected = [
        { detector: "battery-voltage", subjects: 1, usable: 0, last_reading_at: "2026-12-09T11:40:00.000Z", last_usable_at: null },
        { detector: "gateway-offline", subjects: 2, usable: 1, last_reading_at: "2026-12-09T11:40:00.000Z", last_usable_at: "2026-12-09T11:38:00.000Z" },
      ];
      expect(await coverage(managerA.client, F.mgA)).toEqual(expected);
      expect(await coverage(superAdmin.client, F.mgA)).toEqual(expected);
      // Counts and times only: no subject's id, no state.
      const { data } = await managerA.client.rpc("fn_monitoring_coverage", { _microgrid_id: F.mgA });
      expect(Object.keys((data as object[])[0]).sort()).toEqual(["detector", "last_reading_at", "last_usable_at", "subjects", "usable"]);
      // B has Monitoring off: its manager still reads it (it asks no plugin).
      expect(await coverage(managerB.client, F.mgB)).toEqual([{ detector: "gateway-offline", subjects: 1, usable: 0, last_reading_at: null, last_usable_at: null }]);
      // Anyone else, and an unknown microgrid, get monitoring_forbidden; no microgrid, monitoring_arguments.
      for (const user of [managerB, tenantUser, noRole]) {
        expect((await user.client.rpc("fn_monitoring_coverage", { _microgrid_id: F.mgA })).error?.details, user.userId).toBe("monitoring_forbidden");
      }
      expect((await superAdmin.client.rpc("fn_monitoring_coverage", { _microgrid_id: F.unknownMg })).error?.details).toBe("monitoring_forbidden");
      expect((await managerA.client.rpc("fn_monitoring_coverage", { _microgrid_id: null as unknown as string })).error?.details).toBe("monitoring_arguments");
      // Turned on again after the gateway rows were read: they are set aside, as the job sets them aside.
      ownerExec(
        `UPDATE public.monitoring_detector_state SET last_reading_at = '2026-12-09T12:10:00Z', last_evaluated_at = '2026-12-09T12:10:00Z'
          WHERE microgrid_id = '${F.mgA}' AND detector = 'battery-voltage'`,
      );
      ownerExec(
        `INSERT INTO public.mgm_plugin_audit_log (org_id, plugin_name, action, previous_enabled, new_enabled, created_at)
           VALUES ('${F.orgA}', 'monitoring', 'enabled', false, true, '2026-12-09T12:00:00Z')`,
      );
      expect(await coverage(managerA.client, F.mgA)).toEqual([
        { detector: "battery-voltage", subjects: 1, usable: 0, last_reading_at: "2026-12-09T12:10:00.000Z", last_usable_at: null },
      ]);
    } finally {
      ownerExec(`DELETE FROM public.monitoring_detector_state WHERE microgrid_id = '${F.mgA}'`);
      ownerExec(`DELETE FROM public.mgm_plugin_audit_log WHERE org_id = '${F.orgA}' AND plugin_name = 'monitoring'`);
    }
  });

  it("stored incidents stay readable while Monitoring is off, through composeMonitoringReader and not composeMonitoring", async () => {
    const reader = await composeMonitoringReader({ supabase: managerB.client, organizationId: F.orgB });
    if (!reader.ok) throw new Error(reader.code);
    try {
      const listed = await reader.data.monitoring.listIncidents(F.mgB);
      expect(listed).toMatchObject({ ok: true, data: [{ id: F.incidentB, resolution: "recovered", subject_edge_id: F.edgeB }] });
      expect(await reader.data.monitoring.getIncident(F.incidentB)).toMatchObject({ ok: true, data: { id: F.incidentB } });
    } finally {
      await reader.data.dispose();
    }
    expect(await composeMonitoring({ supabase: managerB.client, organizationId: F.orgB })).toMatchObject({
      ok: false,
      status: 409,
      code: "monitoring_disabled",
    });
    // The policy is the microgrid's access: nobody else reads B's incident.
    for (const user of [managerA, tenantUser, noRole]) {
      const { data } = await user.client.from("monitoring_incidents").select("id").eq("id", F.incidentB);
      expect(data, user.userId).toEqual([]);
    }
    const { data: bySuperAdmin } = await superAdmin.client.from("monitoring_incidents").select("id").eq("id", F.incidentB);
    expect(bySuperAdmin).toEqual([{ id: F.incidentB }]);
  });

  it("composeMonitoring sets a rule end to end where Monitoring is on", async () => {
    const composed = await composeMonitoring({ supabase: managerA.client, organizationId: F.orgA });
    if (!composed.ok) throw new Error(composed.code);
    try {
      const set = await composed.data.monitoring.setRule(F.mgA, { detector: "grid-outage", enabled: true, params: GRID });
      expect(set).toMatchObject({ ok: true, data: { detector: "grid-outage", enabled: true, updated_by: managerA.userId } });
      expect(await composed.data.monitoring.setRule(F.mgB, { detector: "grid-outage", enabled: true, params: GRID })).toMatchObject({
        ok: false,
        status: 403,
        code: "monitoring_scope_mismatch",
      });
      const rules = await composed.data.monitoring.listRules(F.mgA);
      expect(rules.ok && rules.data.map((r) => r.detector)).toEqual(["battery-charge", "gateway-offline", "grid-outage"]);
      const health = await composed.data.monitoring.health();
      expect(health).toMatchObject({ ok: true, data: [{ microgrid_id: F.mgA }] });
    } finally {
      await composed.data.dispose();
    }
  });

  // ── The check functions against the detectors' TypeScript ─────────────

  it("fn_monitoring_rule_params_error accepts and refuses exactly what each detector's checkParams does", () => {
    const cases: [string, string][] = [
      ["gateway-offline", '{"confirmations": 3, "quietMinutes": 30}'],
      ["gateway-offline", '{"confirmations": 2, "quietMinutes": 5}'],
      ["gateway-offline", '{"confirmations": 10, "quietMinutes": 1440}'],
      ["gateway-offline", '{"confirmations": 3.0, "quietMinutes": 30}'],
      ["gateway-offline", '{"confirmations": 1e1, "quietMinutes": 30}'],
      ["gateway-offline", '{"confirmations": 1, "quietMinutes": 30}'],
      ["gateway-offline", '{"confirmations": 11, "quietMinutes": 30}'],
      ["gateway-offline", '{"confirmations": 3.5, "quietMinutes": 30}'],
      ["gateway-offline", '{"confirmations": "3", "quietMinutes": 30}'],
      ["gateway-offline", '{"confirmations": null, "quietMinutes": 30}'],
      ["gateway-offline", '{"confirmations": 3, "quietMinutes": 4}'],
      ["gateway-offline", '{"confirmations": 3, "quietMinutes": 1441}'],
      ["gateway-offline", '{"confirmations": 3}'],
      ["gateway-offline", "{}"],
      ["gateway-offline", '{"confirmations": 3, "quietMinutes": 30, "floorV": 50}'],
      ["gateway-offline", "[3, 30]"],
      ["gateway-offline", '"3"'],
      ["grid-outage", '{"floorV": 50, "restoreV": 100, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 50.5, "restoreV": 100.25, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 1, "restoreV": 400, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 0, "restoreV": 100, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 0.5, "restoreV": 100, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 50, "restoreV": 401, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 100, "restoreV": 100, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 100, "restoreV": 50, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 400, "restoreV": 400, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 50, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": "50", "restoreV": 100, "confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 50, "restoreV": 100, "confirmations": 3, "quietMinutes": 30, "levelsPct": [40]}'],
      ["grid-outage", '{"confirmations": 3, "quietMinutes": 30}'],
      ["grid-outage", '{"floorV": 50, "restoreV": 100, "confirmations": 0, "quietMinutes": 30}'],
      // battery-charge (20261213100000): each number at its edges and one past them.
      ["battery-charge", '{"levelsPct": [60, 40, 30], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 2, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [99, 98, 97, 96, 2], "reservePct": 1, "cutoffPct": 0, "marginPct": 1, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [79], "reservePct": 78, "cutoffPct": 77, "marginPct": 20, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40.0], "reservePct": 2e1, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 0, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 100, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 20.5, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 20, "cutoffPct": -1, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 20, "cutoffPct": 99, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 20, "cutoffPct": 10, "marginPct": 0, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 20, "cutoffPct": 10, "marginPct": 21, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": "20", "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      // Its list: empty (the reserve alone), its length, its items' type and range.
      ["battery-charge", '{"levelsPct": [], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [], "reservePct": 94, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [], "reservePct": 95, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [90, 80, 70, 60, 50, 40], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": 40, "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": {"0": 40}, "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": null, "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40.5], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": ["40"], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [null], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [[40]], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [0], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [100], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40, 100], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      // Every ordering problem, alone and together.
      ["battery-charge", '{"levelsPct": [40], "reservePct": 10, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 5, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [30, 40], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40, 40], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [60, 40, 50], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40, 20], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40, 15], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [95], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [94], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [95, 96], "reservePct": 97, "cutoffPct": 98, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30, "floorV": 50}'],
      ["battery-charge", '{"levelsPct": [40], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 1, "quietMinutes": 30}'],
      // battery-voltage (20261213100000): fractions allowed, each at its edges and one past them, then its ordering.
      ["battery-voltage", '{"warnV": 48, "criticalV": 46, "cutoffV": 44, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48.5, "criticalV": 46.25, "cutoffV": 44.1, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 1000, "criticalV": 999.9, "cutoffV": 999.8, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 3, "criticalV": 2, "cutoffV": 1, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 1.9, "criticalV": 1.5, "cutoffV": 1, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 1001, "criticalV": 46, "cutoffV": 44, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 1.9, "cutoffV": 1, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 46, "cutoffV": 0.9, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 46, "cutoffV": 1001, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": "48", "criticalV": 46, "cutoffV": 44, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": null, "cutoffV": 44, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 46, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 48, "cutoffV": 44, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 50, "cutoffV": 44, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 44, "cutoffV": 44, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 43, "cutoffV": 44, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 50, "cutoffV": 52, "confirmations": 3, "quietMinutes": 30}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 46, "cutoffV": 44, "confirmations": 3, "quietMinutes": 30, "levelsPct": []}'],
      ["battery-voltage", '{"warnV": 48, "criticalV": 46, "cutoffV": 44, "confirmations": 11, "quietMinutes": 30}'],
      // meter-voltage (20261213110000): fractions allowed, each at its edges and one past them, then its ordering and the 20 V floor.
      ["meter-voltage", '{"warnV": 207, "criticalV": 196, "restoreV": 216, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207.5, "criticalV": 196.25, "restoreV": 216.1, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 399, "criticalV": 398.5, "restoreV": 400, "confirmations": 10, "quietMinutes": 1440}'],
      ["meter-voltage", '{"warnV": 22, "criticalV": 20.5, "restoreV": 23, "confirmations": 2, "quietMinutes": 5}'],
      ["meter-voltage", '{"warnV": 22, "criticalV": 20, "restoreV": 23, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 15, "criticalV": 10, "restoreV": 16, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 2, "criticalV": 1, "restoreV": 3, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 0.5, "restoreV": 216, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 401, "criticalV": 196, "restoreV": 216, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 196, "restoreV": 400.5, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": "207", "criticalV": 196, "restoreV": 216, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": null, "restoreV": 216, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 196, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 207, "restoreV": 216, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 210, "restoreV": 216, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 196, "restoreV": 207, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 196, "restoreV": 200, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 210, "restoreV": 200, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 196, "restoreV": 216, "confirmations": 3, "quietMinutes": 30, "floorV": 50}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 196, "restoreV": 216, "cutoffV": 180, "confirmations": 3, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 196, "restoreV": 216, "confirmations": 1, "quietMinutes": 30}'],
      ["meter-voltage", '{"warnV": 207, "criticalV": 196, "restoreV": 216, "confirmations": 3, "quietMinutes": 4}'],
    ];
    const sql = ownerRows<{ i: number; problem: string | null }>(
      `SELECT i, public.fn_monitoring_rule_params_error(d, p) AS problem
         FROM (VALUES ${cases.map(([d, p], i) => `(${i}, '${d}', ${jsonb(p)})`).join(", ")}) AS c(i, d, p) ORDER BY i`,
    );
    expect(sql).toHaveLength(cases.length);
    const disagreements: string[] = [];
    cases.forEach(([detector, text], i) => {
      const ts = (BUNDLED_DETECTORS[detector as keyof typeof BUNDLED_DETECTORS] as Detector<unknown>).checkParams(JSON.parse(text));
      const problem = sql[i].problem;
      if (ts.ok !== (problem === null)) disagreements.push(`${detector} ${text}: TypeScript ${ts.ok ? "accepts" : "refuses"}, SQL ${problem ?? "accepts"}`);
      if (!ts.ok && problem && !ts.problems.some((p) => `${p.field}:${p.problem}` === problem)) {
        disagreements.push(`${detector} ${text}: SQL names ${problem}, TypeScript ${ts.problems.map((p) => `${p.field}:${p.problem}`).join(", ")}`);
      }
    });
    expect(disagreements).toEqual([]);
    // Each detector's defaults pass, where it has any.
    for (const name of ["gateway-offline", "grid-outage"] as const) {
      const defaults = BUNDLED_DETECTORS[name].defaults;
      expect(ownerRows<{ p: string | null }>(`SELECT public.fn_monitoring_rule_params_error('${name}', ${jsonb(JSON.stringify(defaults))}) AS p`)).toEqual([{ p: null }]);
    }
  });

  it("fn_monitoring_rule_params_error accepts both battery detectors (20261213100000), refuses a detector no registry holds as unknown, and params over 1 KiB, which checkParams does not judge", () => {
    const battery = '{"levelsPct": [40], "reservePct": 20, "cutoffPct": 10, "marginPct": 5, "confirmations": 3, "quietMinutes": 30}';
    expect(BUNDLED_DETECTORS["battery-charge"].checkParams(JSON.parse(battery)).ok).toBe(true);
    const long = `{"floorV": 50.${"0".repeat(1100)}1, "restoreV": 100, "confirmations": 3, "quietMinutes": 30}`;
    expect(gridOutage.checkParams(JSON.parse(long)).ok).toBe(true);
    expect(
      ownerRows<{ battery: string | null; voltage: string | null; unknown: string; long: string }>(
        `SELECT public.fn_monitoring_rule_params_error('battery-charge', ${jsonb(battery)}) AS battery,
                public.fn_monitoring_rule_params_error('battery-voltage', ${jsonb(JSON.stringify(PACK))}) AS voltage,
                public.fn_monitoring_rule_params_error('no-such-detector', ${jsonb("{}")}) AS unknown,
                public.fn_monitoring_rule_params_error('grid-outage', ${jsonb(long)}) AS long`,
      ),
    ).toEqual([{ battery: null, voltage: null, unknown: "detector:unknown", long: "params:too_large" }]);
  });

  it("fn_monitoring_incident_facts_error accepts the facts every transition of each detector produces, and nothing else", () => {
    const transitions: [string, string, Facts][] = [];
    const record = (detector: string, played: ReturnType<typeof play>) =>
      played.transitions.forEach((t) => transitions.push([detector, t.kind, t.facts]));
    const at = (i: number) => T0 + i * TICK;
    for (const confirmations of [2, 3, 10]) {
      const params = { confirmations, quietMinutes: 5 };
      // The backend unreadable, then back.
      const backend = [
        ...Array.from({ length: confirmations }, (_, i) => unreadable(at(i))),
        ...Array.from({ length: confirmations }, (_, i) => answered(at(confirmations + i))),
      ];
      record("gateway-offline", play(gatewayOffline, params, backend));
      // One gateway reported offline, then online again.
      const gateway = (state: "online" | "offline") => (t: number) => answered(t, { gateways: [{ edgeId: F.edgeA, state, at: t }] });
      const offline = [
        ...Array.from({ length: confirmations }, (_, i) => gateway("offline")(at(i))),
        ...Array.from({ length: confirmations }, (_, i) => gateway("online")(at(confirmations + i))),
      ];
      record("gateway-offline", play(gatewayOffline, params, offline, { kind: "gateway", edgeId: F.edgeA }));
      // Every phase down, then one back, at levels with fractions.
      const grid = { floorV: 50.5, restoreV: 180.25, confirmations, quietMinutes: 5 };
      const phases = (volts: number) => (t: number) =>
        answered(t, { grid: { l1: { value: volts, at: t }, l2: { value: volts / 2, at: t }, l3: { value: 0, at: t } } });
      const outage = [
        ...Array.from({ length: confirmations }, (_, i) => phases(3.141)(at(i))),
        ...Array.from({ length: confirmations }, (_, i) => phases(231.0000000001 + i)(at(confirmations + i))),
      ];
      record("grid-outage", play(gridOutage, grid, outage));
      // The charge falling through every level to the reserve, then back, with fractions read.
      const charge = { levelsPct: [98, 60, 40, 30, 21], reservePct: 20, cutoffPct: 0, marginPct: 1, confirmations, quietMinutes: 5 };
      const soc = (pct: number) => (t: number) => answered(t, { battery: { socPct: { value: pct, at: t } } });
      const drain = [55.5, 35.25, 25, 20.999, 0, 100].flatMap((pct, step) =>
        Array.from({ length: confirmations }, (_, i) => soc(pct)(at(step * confirmations + i))),
      );
      record("battery-charge", play(batteryCharge, charge, drain));
      // Reserve alone, no warn levels.
      const reserveOnly = { levelsPct: [], reservePct: 30, cutoffPct: 5, marginPct: 20, confirmations, quietMinutes: 5 };
      record("battery-charge", play(batteryCharge, reserveOnly, [30, 51].flatMap((pct, step) => Array.from({ length: confirmations }, (_, i) => soc(pct)(at(step * confirmations + i))))));
      // The pack voltage at rest under the warn level, discharging under the critical one, then charging, with
      // fractions read; and a 1000 V rule read at the top of its band, which PACK_PLAUSIBLE_V cuts to 1500 V.
      const pack = (volts: number, direction: "charging" | "discharging" | "idle") => (t: number) =>
        answered(t, { battery: { voltageV: { value: volts, at: t }, powerW: { value: direction === "charging" ? -500 : direction === "idle" ? 0 : 500, at: t, direction } } });
      const sag = [pack(47.95, "idle"), pack(45.125, "discharging"), pack(53.3333, "charging")].flatMap((frame, step) =>
        Array.from({ length: confirmations }, (_, i) => frame(at(step * confirmations + i))),
      );
      record("battery-voltage", play(batteryVoltage, { warnV: 48, criticalV: 46, cutoffV: 44.5, confirmations, quietMinutes: 5 }, sag));
      const high = [pack(999, "idle"), pack(500.5, "idle"), pack(1500, "charging")].flatMap((frame, step) =>
        Array.from({ length: confirmations }, (_, i) => frame(at(step * confirmations + i))),
      );
      record("battery-voltage", play(batteryVoltage, { warnV: 1000, criticalV: 999.5, cutoffV: 2, confirmations, quietMinutes: 5 }, high));
      // A meter's voltage under the warn level, then the critical one, then back, with fractions read, at the
      // 20 V floor and the 500 V top; and the summary over three meters (20261213110000).
      const meterParams = { warnV: 207, criticalV: 196.5, restoreV: 216, confirmations, quietMinutes: 5 };
      const one = (v: number) => (t: number) => meterVolts(t, { [F.deviceA]: v });
      const sagged = [one(206.95), one(20), one(500)].flatMap((frame, step) =>
        Array.from({ length: confirmations }, (_, i) => frame(at(step * confirmations + i))),
      );
      record("meter-voltage", play(meterVoltage, meterParams, sagged, { kind: "meter", deviceId: F.deviceA }));
      const three = (a: number, b: number, c: number) => ({ m1: a, m2: b, m3: c });
      const summary = playMeters(
        [three(230, 230, 230), three(200, 230, 230), three(200, 200, 230), three(200, 190.5, 230), three(240, 240, 240)].flatMap((v, step) =>
          Array.from({ length: confirmations }, (_, i) => ({ reading: meterVolts(at(step * confirmations + i), v), covered: ["m1", "m2", "m3"] })),
        ),
        meterParams,
      );
      expect(summary.summary.map((t) => t.kind), `summary ${confirmations}`).toEqual(["opened", "escalated", "escalated", "resolved"]);
      summary.events.forEach((t) => transitions.push(["meter-voltage", t.kind, t.facts]));
      // The summary reopened after its quiet period on a check on which its low meter gave no reading:
      // its facts carry no voltage.
      const pair = (a: number, b: number | undefined) => ({ m1: a, m2: b });
      // A quiet period of confirmations + 1 checks: meter 2 opens inside it, and it ends on the check after.
      const reopenParams = { ...meterParams, quietMinutes: ((confirmations + 1) * TICK) / 60_000 };
      const reopen = playMeters(
        [
          ...[pair(200, 230), pair(200, 230), pair(230, 230)].flatMap((v, step) =>
            Array.from({ length: confirmations }, (_, i) => ({ reading: meterVolts(at(step * confirmations + i), v), covered: ["m1", "m2"] })),
          ),
          ...Array.from({ length: confirmations }, (_, i) => ({ reading: meterVolts(at(3 * confirmations + i), pair(230, 200)), covered: ["m1", "m2"] })),
          { reading: meterVolts(at(4 * confirmations), pair(230, undefined)), covered: ["m1", "m2"] },
        ],
        reopenParams,
      );
      const unread = reopen.summary.at(-1)!;
      expect([unread.kind, unread.check, unread.facts.voltageV], `reopened ${confirmations}`).toEqual(["opened", 4 * confirmations, undefined]);
      reopen.events.forEach((t) => transitions.push(["meter-voltage", t.kind, t.facts]));
    }
    // A condition back inside the quiet period: it reopens once the quiet
    // period ends, reporting no more readings than its confirmations.
    for (const confirmations of [2, 3, 10]) {
      for (const played of quietReturn(confirmations)) {
        expect(played.transitions.map((t) => t.kind), `${played.detector} ${confirmations}`).toEqual(["opened", "resolved", "opened"]);
        expect(played.transitions[2].facts.readings).toBe(confirmations);
        played.transitions.forEach((t) => transitions.push([played.detector, t.kind, t.facts]));
      }
    }
    // A long outage: the duration grows with it.
    const days = 40;
    const long = [
      ...[0, 1, 2].map((i) => answered(T0 + i * TICK, { grid: { l1: { value: 0, at: T0 + i * TICK } } })),
      // A reading inside every gap of MAX_GAP_MS keeps the run whole.
      ...Array.from({ length: (days * 24 * 60) / 8 }, (_, i) => {
        const t = T0 + 3 * TICK + i * 8 * 60_000;
        return answered(t, { grid: { l1: { value: 0, at: t } } });
      }),
    ];
    const end = T0 + 3 * TICK + (days * 24 * 60) * 60_000;
    long.push(...[0, 1, 2].map((i) => answered(end + i * TICK, { grid: { l1: { value: 230, at: end + i * TICK } } })));
    record("grid-outage", play(gridOutage, gridOutage.defaults!, long));

    const kinds = new Set(transitions.map(([d, k]) => `${d}:${k}`));
    expect([...kinds].sort()).toEqual([
      "battery-charge:escalated",
      "battery-charge:opened",
      "battery-charge:resolved",
      "battery-voltage:escalated",
      "battery-voltage:opened",
      "battery-voltage:resolved",
      "gateway-offline:opened",
      "gateway-offline:resolved",
      "grid-outage:opened",
      "grid-outage:resolved",
      "meter-voltage:escalated",
      "meter-voltage:opened",
      "meter-voltage:resolved",
    ]);
    expect(Math.max(...transitions.map(([, , f]) => f.durationMs ?? 0))).toBeGreaterThan(days * 24 * 3_600_000 - 3_600_000);

    const sql = ownerRows<{ i: number; problem: string | null }>(
      `SELECT i, public.fn_monitoring_incident_facts_error(d, f) AS problem
         FROM (VALUES ${transitions.map(([d, , f], i) => `(${i}, '${d}', ${jsonb(JSON.stringify(f))})`).join(", ")}) AS c(i, d, f) ORDER BY i`,
    );
    const refused = sql.filter((r) => r.problem !== null).map((r) => `${transitions[r.i][0]} ${JSON.stringify(transitions[r.i][2])}: ${r.problem}`);
    expect(refused).toEqual([]);

    const wrong: [string, string, string | null][] = [
      ["gateway-offline", '{"readings": 3, "note": "down"}', "facts:shape"],
      ["gateway-offline", '{"readings": "3"}', "readings:not_a_number"],
      ["gateway-offline", '{"readings": 0}', "readings:out_of_range"],
      ["gateway-offline", '{"readings": 3, "durationMs": -1}', "durationMs:out_of_range"],
      ["gateway-offline", '{"readings": 3, "durationMs": 1.5}', "durationMs:not_a_number"],
      ["gateway-offline", '{"voltageV": 0, "floorV": 50, "readings": 3}', "facts:shape"],
      ["gateway-offline", "{}", "facts:shape"],
      ["gateway-offline", "[]", "facts:not_an_object"],
      ["grid-outage", '{"voltageV": 0, "floorV": 50}', "facts:shape"],
      ["grid-outage", '{"voltageV": 600, "floorV": 50, "readings": 3}', "voltageV:out_of_range"],
      ["grid-outage", '{"voltageV": 0, "floorV": 0, "readings": 3}', "floorV:out_of_range"],
      ["grid-outage", '{"voltageV": 0, "restoreV": 100, "readings": 3}', "facts:shape"],
      ["grid-outage", `{"voltageV": 0.${"1".repeat(600)}, "floorV": 50, "readings": 3}`, "facts:too_large"],
      ["battery-charge", '{"socPct": 30, "levelPct": 40}', "facts:shape"],
      ["battery-charge", '{"socPct": 30, "levelPct": 40, "readings": 3, "restorePct": 45}', "facts:shape"],
      ["battery-charge", '{"socPct": 30, "restorePct": 45, "readings": 3}', "facts:shape"],
      ["battery-charge", '{"voltageV": 0, "floorV": 50, "readings": 3}', "facts:shape"],
      ["battery-charge", '{"socPct": 101, "levelPct": 40, "readings": 3}', "socPct:out_of_range"],
      ["battery-charge", '{"socPct": -0.5, "levelPct": 40, "readings": 3}', "socPct:out_of_range"],
      ["battery-charge", '{"socPct": "30", "levelPct": 40, "readings": 3}', "socPct:not_a_number"],
      ["battery-charge", '{"socPct": 30, "levelPct": 40.5, "readings": 3}', "levelPct:not_a_number"],
      ["battery-charge", '{"socPct": 30, "levelPct": 0, "readings": 3}', "levelPct:out_of_range"],
      ["battery-charge", '{"socPct": 30, "levelPct": 100, "readings": 3}', "levelPct:out_of_range"],
      ["battery-charge", '{"socPct": 30, "restorePct": 1, "readings": 3, "durationMs": 0}', "restorePct:out_of_range"],
      ["battery-charge", '{"socPct": 30, "restorePct": 100, "readings": 3, "durationMs": 0}', "restorePct:out_of_range"],
      ["battery-charge", '{"socPct": 0, "levelPct": 1, "readings": 1}', null],
      ["battery-charge", '{"socPct": 100, "restorePct": 99, "readings": 10, "durationMs": 0}', null],
      ["battery-voltage", '{"voltageV": 47, "levelV": 48, "readings": 3}', "facts:shape"],
      ["battery-voltage", '{"packV": 47, "levelV": 48, "readings": 3, "durationMs": 0}', "facts:shape"],
      ["battery-voltage", '{"packV": 47, "readings": 3, "durationMs": 0, "restoreV": 50}', "facts:shape"],
      ["battery-voltage", '{"packV": 0, "levelV": 48, "readings": 3}', "packV:out_of_range"],
      ["battery-voltage", '{"packV": 1500.5, "levelV": 48, "readings": 3}', "packV:out_of_range"],
      ["battery-voltage", '{"packV": "47", "levelV": 48, "readings": 3}', "packV:not_a_number"],
      ["battery-voltage", '{"packV": 47, "levelV": 1.5, "readings": 3}', "levelV:out_of_range"],
      ["battery-voltage", '{"packV": 47, "levelV": 1000.5, "readings": 3}', "levelV:out_of_range"],
      ["battery-voltage", '{"packV": 1, "levelV": 2, "readings": 1}', null],
      ["battery-voltage", '{"packV": 1500, "readings": 10, "durationMs": 0}', null],
      // meter-voltage: a meter's shapes, the summary's with its count, and nothing mixed (20261213110000).
      ["meter-voltage", '{"voltageV": 200, "levelV": 207, "readings": 3}', null],
      ["meter-voltage", '{"voltageV": 220, "restoreV": 216, "readings": 3, "durationMs": 0}', null],
      ["meter-voltage", '{"meters": 40, "voltageV": 199, "levelV": 207, "readings": 3}', null],
      // The summary's opening or escalation with no voltage (no counted meter read below the level on that check); a meter's never.
      ["meter-voltage", '{"meters": 2, "levelV": 207, "readings": 3}', null],
      ["meter-voltage", '{"levelV": 207, "readings": 3}', "facts:shape"],
      ["meter-voltage", '{"meters": 200, "metersSilent": 0, "restoreV": 216, "readings": 3, "durationMs": 0}', null],
      ["meter-voltage", '{"meters": 1, "metersSilent": 200, "restoreV": 216, "readings": 3, "durationMs": 0}', null],
      ["meter-voltage", '{"meters": 1, "metersSilent": 201, "restoreV": 216, "readings": 3, "durationMs": 0}', "metersSilent:out_of_range"],
      ["meter-voltage", '{"meters": 1, "metersSilent": -1, "restoreV": 216, "readings": 3, "durationMs": 0}', "metersSilent:out_of_range"],
      ["meter-voltage", '{"meters": 1, "metersSilent": 0.5, "restoreV": 216, "readings": 3, "durationMs": 0}', "metersSilent:not_a_number"],
      // The summary's resolution must say how many stopped reporting.
      ["meter-voltage", '{"meters": 200, "restoreV": 216, "readings": 3, "durationMs": 0}', "facts:shape"],
      ["meter-voltage", '{"meters": 1, "metersSilent": 0, "voltageV": 199, "levelV": 207, "readings": 3}', "facts:shape"],
      ["meter-voltage", '{"meters": 1, "voltageV": 0, "levelV": 2, "readings": 1}', null],
      ["meter-voltage", '{"meters": 0, "voltageV": 199, "levelV": 207, "readings": 3}', "meters:out_of_range"],
      ["meter-voltage", '{"meters": 201, "metersSilent": 0, "restoreV": 216, "readings": 3, "durationMs": 0}', "meters:out_of_range"],
      ["meter-voltage", '{"meters": 1.5, "voltageV": 199, "levelV": 207, "readings": 3}', "meters:not_a_number"],
      ["meter-voltage", '{"meters": 3, "voltageV": 220, "restoreV": 216, "readings": 3, "durationMs": 0}', "facts:shape"],
      ["meter-voltage", '{"meters": 3, "restoreV": 216, "readings": 3}', "facts:shape"],
      ["meter-voltage", '{"voltageV": 200, "floorV": 50, "readings": 3}', "facts:shape"],
      ["meter-voltage", '{"packV": 47, "levelV": 48, "readings": 3}', "facts:shape"],
      ["meter-voltage", '{"voltageV": 501, "levelV": 207, "readings": 3}', "voltageV:out_of_range"],
      ["meter-voltage", '{"voltageV": 200, "levelV": 207, "readings": 3, "deviceId": 1}', "facts:shape"],
      ["no-such-detector", '{"readings": 3}', "detector:unknown"],
    ];
    const answers = ownerRows<{ i: number; problem: string | null }>(
      `SELECT i, public.fn_monitoring_incident_facts_error(d, f) AS problem
         FROM (VALUES ${wrong.map(([d, f], i) => `(${i}, '${d}', ${jsonb(f)})`).join(", ")}) AS c(i, d, f) ORDER BY i`,
    );
    expect(answers.map((a) => a.problem)).toEqual(wrong.map(([, , p]) => p));
  });

  // ── Inside an owner block that is never kept ───────────────────────────

  it("one open incident per condition, a subject on the microgrid and the microgrid's own organization, for every writer", () => {
    const I = (n: number) => `a4710000-0000-4000-8007-${String(n).padStart(12, "0")}`;
    const r = ownerReport<Record<string, StepResult>>(
      [
        step("site", incident({ id: I(1) })),
        step("site_again", incident({ id: I(2) })),
        step("other_detector", incident({ id: I(3), detector: "gateway-offline", severity: "critical", facts: '{"readings": 3}' })),
        step("edge", incident({ id: I(4), detector: "gateway-offline", edge: F.edgeA, severity: "critical", facts: '{"readings": 3}' })),
        step("edge_again", incident({ id: I(5), detector: "gateway-offline", edge: F.edgeA, severity: "critical", facts: '{"readings": 3}' })),
        step("device", incident({ id: I(6), detector: "gateway-offline", device: F.deviceA, severity: "critical", facts: '{"readings": 3}' })),
        // Once the first resolves, the same condition may open again.
        `  UPDATE public.monitoring_incidents SET resolved_at = now(), resolution = 'recovered', facts = '{"voltageV": 230, "restoreV": 100, "readings": 3, "durationMs": 60000}' WHERE id = '${I(1)}';`,
        step("site_after_resolved", incident({ id: I(7) })),
        step("both_subjects", incident({ id: I(8), detector: "gateway-offline", edge: F.edgeA, device: F.deviceA, severity: "critical", facts: '{"readings": 3}' })),
        step("edge_elsewhere", incident({ id: I(9), detector: "gateway-offline", edge: F.edgeB, severity: "critical", facts: '{"readings": 3}' })),
        step("org_mismatch", incident({ id: I(10), org: F.orgB })),
        step("bad_facts", incident({ id: I(11), mg: F.mgB, org: F.orgB, facts: '{"voltageV": 0, "floorV": 50, "readings": 3, "text": "x"}' })),
        step("info_severity", incident({ id: I(12), mg: F.mgB, org: F.orgB, severity: "info" })),
        step("unknown_detector", incident({ id: I(13), mg: F.mgB, org: F.orgB, detector: "no-such-detector" })),
        step("opened_before_started", `INSERT INTO public.monitoring_incidents (${INCIDENT_COLUMNS}) VALUES ('${I(14)}', '${F.orgB}', '${F.mgB}', 'grid-outage', NULL, NULL, 'warn', now(), now() - interval '1 minute', '{"voltageV": 0, "floorV": 50, "readings": 3}')`),
      ].join("\n"),
    );
    expect(r.site).toEqual({ ok: true });
    expect(r.site_again).toMatchObject({ ok: false, sqlstate: "23505", constraint: "monitoring_incidents_open_key" });
    expect(r.other_detector).toEqual({ ok: true });
    expect(r.edge).toEqual({ ok: true });
    expect(r.edge_again).toMatchObject({ ok: false, constraint: "monitoring_incidents_open_key" });
    expect(r.device).toEqual({ ok: true });
    expect(r.site_after_resolved).toEqual({ ok: true });
    expect(r.both_subjects).toMatchObject({ ok: false, constraint: "monitoring_incidents_one_subject" });
    expect(r.edge_elsewhere).toMatchObject({ ok: false, sqlstate: "55000", detail: "monitoring_subject_elsewhere" });
    expect(r.org_mismatch).toMatchObject({ ok: false, sqlstate: "55000", detail: "monitoring_org_mismatch" });
    expect(r.bad_facts).toMatchObject({ ok: false, constraint: "monitoring_incidents_facts_valid" });
    expect(r.info_severity).toMatchObject({ ok: false, constraint: "monitoring_incidents_severity_known" });
    expect(r.unknown_detector).toMatchObject({ ok: false, constraint: "monitoring_incidents_detector_known" });
    expect(r.opened_before_started).toMatchObject({ ok: false, constraint: "monitoring_incidents_started_before_opened" });
  });

  it("a meter voltage incident is the summary, about the site with a count of meters, or a meter's, about the device with none, and a resolved summary keeps its count (20261213110000)", () => {
    const I = (n: number) => `a4710000-0000-4000-800c-${String(n).padStart(12, "0")}`;
    const low = '{"voltageV": 200, "levelV": 207, "readings": 3}';
    const summary = '{"meters": 2, "voltageV": 199, "levelV": 207, "readings": 3}';
    const r = ownerReport<Record<string, unknown>>(
      [
        step("summary", incident({ id: I(1), detector: "meter-voltage", facts: summary })),
        step("meter", incident({ id: I(2), detector: "meter-voltage", device: F.deviceA, facts: low })),
        step("summary_without_count", incident({ id: I(3), mg: F.mgB, org: F.orgB, detector: "meter-voltage", facts: low })),
        step("device_with_count", incident({ id: I(4), detector: "meter-voltage", device: F.deviceA, facts: summary })),
        step("edge_subject", incident({ id: I(6), mg: F.mgB, org: F.orgB, detector: "meter-voltage", edge: F.edgeB, facts: summary })),
        // A count update at the same severity, then the summary's resolution, which apply writes with its count.
        step("count_grows", `UPDATE public.monitoring_incidents SET escalated_at = now(), facts = '{"meters": 3, "voltageV": 198, "levelV": 207, "readings": 3}' WHERE id = '${I(1)}'`),
        step("summary_resolved", `UPDATE public.monitoring_incidents SET resolved_at = now() + interval '1 second', resolution = 'recovered', facts = '{"meters": 3, "metersSilent": 1, "restoreV": 216, "readings": 3, "durationMs": 600000}' WHERE id = '${I(1)}'`),
        step("meter_resolved_with_count", `UPDATE public.monitoring_incidents SET resolved_at = now(), resolution = 'recovered', facts = '{"meters": 1, "metersSilent": 0, "restoreV": 216, "readings": 3, "durationMs": 0}' WHERE id = '${I(2)}'`),
        step("meter_resolved", `UPDATE public.monitoring_incidents SET resolved_at = now(), resolution = 'recovered', facts = '{"voltageV": 220, "restoreV": 216, "readings": 3, "durationMs": 0}' WHERE id = '${I(2)}'`),
        // A meter's open incident goes with its device.
        step("meter_again", incident({ id: I(5), detector: "meter-voltage", device: F.deviceA, facts: low })),
        `  DELETE FROM public.devices WHERE id = '${F.deviceA}';`,
        val("after_device", `SELECT jsonb_agg(id ORDER BY id) FROM public.monitoring_incidents WHERE detector = 'meter-voltage'`),
      ].join("\n"),
    );
    expect(r.summary).toEqual({ ok: true });
    expect(r.meter).toEqual({ ok: true });
    expect(r.summary_without_count).toMatchObject({ ok: false, constraint: "monitoring_incidents_meter_voltage_subject" });
    expect(r.device_with_count).toMatchObject({ ok: false, constraint: "monitoring_incidents_meter_voltage_subject" });
    expect(r.edge_subject).toMatchObject({ ok: false, constraint: "monitoring_incidents_meter_voltage_subject" });
    expect(r.count_grows).toEqual({ ok: true });
    expect(r.summary_resolved).toEqual({ ok: true });
    expect(r.meter_resolved_with_count).toMatchObject({ ok: false, constraint: "monitoring_incidents_meter_voltage_subject" });
    expect(r.meter_resolved).toEqual({ ok: true });
    expect(r.meter_again).toEqual({ ok: true });
    expect(r.after_device).toEqual([I(1)]);
  });

  it("an incident changes only by escalation and resolution, and a resolved one never", () => {
    const ID = "a4710000-0000-4000-8008-000000000001";
    const ID2 = "a4710000-0000-4000-8008-000000000002";
    const upd = (set: string, id = ID) => `UPDATE public.monitoring_incidents SET ${set} WHERE id = '${id}'`;
    const r = ownerReport<Record<string, StepResult>>(
      [
        `  ${incident({ id: ID })};`,
        `  ${incident({ id: ID2, detector: "gateway-offline", edge: F.edgeA, severity: "critical", facts: '{"readings": 3}' })};`,
        step("noop", upd("severity = severity")),
        step("move_opening", upd("opened_at = opened_at - interval '1 minute'")),
        step("move_start", upd("started_at = started_at - interval '1 minute'")),
        step("move_microgrid", upd(`microgrid_id = '${F.mgB}'`)),
        step("move_subject", upd(`subject_device_id = '${F.deviceA}'`, ID2)),
        step("facts_alone", upd(`facts = '{"voltageV": 1, "floorV": 50, "readings": 3}'`)),
        step("severity_alone", upd("severity = 'critical'")),
        step("escalate_warn", upd(`escalated_at = now(), facts = '{"voltageV": 1, "floorV": 50, "readings": 3}'`)),
        step("escalate_critical", upd("escalated_at = now() + interval '1 minute', severity = 'critical'")),
        step("escalate_back", upd("escalated_at = now()")),
        step("escalate_null", upd("escalated_at = NULL")),
        step("severity_falls", upd("escalated_at = now() + interval '2 minutes', severity = 'warn'")),
        step("resolve_and_escalate", upd("escalated_at = now() + interval '3 minutes', resolved_at = now() + interval '3 minutes', resolution = 'recovered'")),
        step("resolution_without_time", upd("resolution = 'recovered'")),
        step("resolve_before_escalation", upd("resolved_at = now(), resolution = 'recovered'")),
        step("resolve_unchecked", upd("resolved_at = now() + interval '5 minutes', resolution = 'unchecked'")),
        step("after_resolved_facts", upd(`facts = '{"voltageV": 230, "restoreV": 100, "readings": 3, "durationMs": 1}'`)),
        step("after_resolved_resolution", upd("resolution = 'recovered'")),
        step("after_resolved_noop", upd("facts = facts")),
        step("resolve_with_facts", upd(`resolved_at = now(), resolution = 'recovered', facts = '{"readings": 3, "durationMs": 120000}'`, ID2)),
        val("final", `SELECT jsonb_build_object('severity', severity, 'resolution', resolution, 'escalated', escalated_at IS NOT NULL) FROM public.monitoring_incidents WHERE id = '${ID}'`),
      ].join("\n"),
    ) as Record<string, StepResult> & { final: unknown };
    const guard = (detail: string) => ({ ok: false, sqlstate: "55000", detail });
    expect(r.noop).toEqual({ ok: true });
    expect(r.move_opening).toMatchObject(guard("monitoring_incident_immutable"));
    expect(r.move_start).toMatchObject(guard("monitoring_incident_immutable"));
    expect(r.move_microgrid).toMatchObject(guard("monitoring_incident_immutable"));
    expect(r.move_subject).toMatchObject(guard("monitoring_incident_immutable"));
    expect(r.facts_alone).toMatchObject(guard("monitoring_incident_facts"));
    expect(r.severity_alone).toMatchObject(guard("monitoring_incident_escalation"));
    // An escalation that keeps the severity (a deeper level of the same one) is allowed.
    expect(r.escalate_warn).toEqual({ ok: true });
    expect(r.escalate_critical).toEqual({ ok: true });
    expect(r.escalate_back).toMatchObject(guard("monitoring_incident_escalation"));
    expect(r.escalate_null).toMatchObject(guard("monitoring_incident_escalation"));
    expect(r.severity_falls).toMatchObject(guard("monitoring_incident_escalation"));
    expect(r.resolve_and_escalate).toMatchObject(guard("monitoring_incident_escalation"));
    expect(r.resolution_without_time).toMatchObject({ ok: false, constraint: "monitoring_incidents_resolved_with_resolution" });
    expect(r.resolve_before_escalation).toMatchObject({ ok: false, constraint: "monitoring_incidents_resolved_after_changes" });
    expect(r.resolve_unchecked).toEqual({ ok: true });
    expect(r.after_resolved_facts).toMatchObject(guard("monitoring_incident_resolved"));
    expect(r.after_resolved_resolution).toMatchObject(guard("monitoring_incident_resolved"));
    expect(r.after_resolved_noop).toEqual({ ok: true });
    expect(r.resolve_with_facts).toEqual({ ok: true });
    expect(r.final).toEqual({ severity: "critical", resolution: "unchecked", escalated: true });
  });

  it("a state row is single per microgrid, detector and subject, keeps its identity, never moves its times back, and holds whole groups", () => {
    const S = (n: number) => `a4710000-0000-4000-8009-${String(n).padStart(12, "0")}`;
    const upd = (set: string, id = S(1)) => `UPDATE public.monitoring_detector_state SET ${set} WHERE id = '${id}'`;
    const ts = (ms: number | undefined) => (ms === undefined ? "NULL" : `to_timestamp(${ms} / 1000.0)`);
    const lit = (v: string | number | undefined) => (v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${v}'`);
    const quietStates = [2, 3, 10]
      .flatMap((c) => quietReturn(c).flatMap((p) => p.states))
      .map(({ open, run }) =>
        [
          `open_depth = ${lit(open?.depth)}, open_severity = ${lit(open?.severity)}`,
          `open_opened_at = ${ts(open?.openedAt)}, open_since = ${ts(open?.since)}`,
          `run_toward = ${lit(run?.toward)}, run_count = ${lit(run?.count)}, run_depth = ${lit(run?.depth)}, run_since = ${ts(run?.since)}`,
        ].join(", "),
      );
    expect(quietStates.length).toBeGreaterThan(0);
    const r = ownerReport<Record<string, StepResult>>(
      [
        step("site", stateRow({ id: S(1) })),
        step("site_again", stateRow({ id: S(2) })),
        step("edge", stateRow({ id: S(3), edge: F.edgeA })),
        step("edge_again", stateRow({ id: S(4), edge: F.edgeA })),
        step("edge_elsewhere", stateRow({ id: S(5), edge: F.edgeB })),
        step("both_subjects", stateRow({ id: S(6), edge: F.edgeA, device: F.deviceA })),
        step("unknown_detector", stateRow({ id: S(7), detector: "no-such-detector" })),
        step("evaluate", upd("last_evaluated_at = now() + interval '1 minute', last_attempt_at = now() + interval '1 minute', open_depth = 1, open_severity = 'critical', open_opened_at = now(), open_since = now() - interval '4 minutes', run_toward = 'resolve', run_count = 1, run_depth = 0, run_since = now(), last_reading_at = now(), last_usable_at = now(), resolved_at = NULL")),
        step("evaluated_back", upd("last_evaluated_at = now()")),
        step("attempt_back", upd("last_attempt_at = now()")),
        step("move_subject", upd(`subject_edge_id = '${F.edgeA}'`)),
        step("move_detector", upd("detector = 'grid-outage'")),
        step("open_half", upd("open_depth = NULL")),
        step("run_half", upd("run_count = NULL")),
        step("run_too_long", upd("run_count = 11")),
        step("open_since_after", upd("open_since = open_opened_at + interval '1 second'")),
        // Last, since each changes the row: every state a condition back
        // inside the quiet period passes through, stored as MON 5 stores it.
        ...quietStates.map((sql, i) => step(`quiet_${i}`, upd(sql))),
      ].join("\n"),
    );
    const guard = (detail: string) => ({ ok: false, sqlstate: "55000", detail });
    expect(r.site).toEqual({ ok: true });
    expect(r.site_again).toMatchObject({ ok: false, sqlstate: "23505", constraint: "monitoring_detector_state_subject_key" });
    expect(r.edge).toEqual({ ok: true });
    expect(r.edge_again).toMatchObject({ ok: false, constraint: "monitoring_detector_state_subject_key" });
    expect(r.edge_elsewhere).toMatchObject(guard("monitoring_subject_elsewhere"));
    expect(r.both_subjects).toMatchObject({ ok: false, constraint: "monitoring_detector_state_one_subject" });
    expect(r.unknown_detector).toMatchObject({ ok: false, constraint: "monitoring_detector_state_detector_known" });
    expect(r.evaluate).toEqual({ ok: true });
    expect(r.evaluated_back).toMatchObject(guard("monitoring_state_time"));
    expect(r.attempt_back).toMatchObject(guard("monitoring_state_time"));
    expect(r.move_subject).toMatchObject(guard("monitoring_state_immutable"));
    expect(r.move_detector).toMatchObject(guard("monitoring_state_immutable"));
    expect(r.open_half).toMatchObject({ ok: false, constraint: "monitoring_detector_state_open_whole" });
    expect(r.run_half).toMatchObject({ ok: false, constraint: "monitoring_detector_state_run_whole" });
    expect(r.run_too_long).toMatchObject({ ok: false, constraint: "monitoring_detector_state_run_shape" });
    expect(r.open_since_after).toMatchObject({ ok: false, constraint: "monitoring_detector_state_open_shape" });
    const refusedStates = quietStates.map((sql, i) => [sql, r[`quiet_${i}`]] as const).filter(([, result]) => !result.ok);
    expect(refusedStates).toEqual([]);
  });

  it("a rule keeps its microgrid, detector and creation, and loses its author, not itself, when that person is deleted", () => {
    const R = "a4710000-0000-4000-800a-000000000001";
    const upd = (set: string) => `UPDATE public.monitoring_rules SET ${set} WHERE id = '${R}'`;
    const r = ownerReport<Record<string, StepResult | unknown>>(
      [
        // On B, which holds no rule: fn_monitoring_set_rule refuses there while Monitoring is off.
        `  INSERT INTO public.monitoring_rules (id, microgrid_id, detector, enabled, params, updated_by)
             VALUES ('${R}', '${F.mgB}', 'gateway-offline', true, '{"confirmations": 3, "quietMinutes": 30}', '${noRole.userId}');`,
        step("move_microgrid", upd(`microgrid_id = '${F.mgA}'`)),
        step("move_detector", upd("detector = 'grid-outage'")),
        step("move_creation", upd("created_at = created_at - interval '1 day'")),
        step("time_back", upd("updated_at = created_at - interval '1 second'")),
        step("change", upd(`enabled = false, params = '{"confirmations": 5, "quietMinutes": 60}', updated_at = now(), updated_by = '${managerA.userId}'`)),
        step("bad_params", upd(`params = '{"confirmations": 1, "quietMinutes": 60}'`)),
        step("unknown_detector", `INSERT INTO public.monitoring_rules (microgrid_id, detector, enabled, params) VALUES ('${F.mgB}', 'no-such-detector', true, '{}')`),
        step("second_rule", `INSERT INTO public.monitoring_rules (microgrid_id, detector, enabled, params) VALUES ('${F.mgB}', 'gateway-offline', true, '{"confirmations": 3, "quietMinutes": 30}')`),
        `  DELETE FROM auth.users WHERE id = '${managerA.userId}';`,
        val("after_delete", `SELECT jsonb_build_object('updated_by', updated_by, 'enabled', enabled) FROM public.monitoring_rules WHERE id = '${R}'`),
      ].join("\n"),
    ) as Record<string, StepResult> & { after_delete: unknown };
    const guard = (detail: string) => ({ ok: false, sqlstate: "55000", detail });
    expect(r.move_microgrid).toMatchObject(guard("monitoring_rule_immutable"));
    expect(r.move_detector).toMatchObject(guard("monitoring_rule_immutable"));
    expect(r.move_creation).toMatchObject(guard("monitoring_rule_immutable"));
    expect(r.time_back).toMatchObject(guard("monitoring_rule_time"));
    expect(r.change).toEqual({ ok: true });
    expect(r.bad_params).toMatchObject({ ok: false, constraint: "monitoring_rules_params_valid" });
    expect(r.unknown_detector).toMatchObject({ ok: false, constraint: "monitoring_rules_detector_known" });
    expect(r.second_rule).toMatchObject({ ok: false, sqlstate: "23505", constraint: "monitoring_rules_microgrid_detector_key" });
    expect(r.after_delete).toEqual({ updated_by: null, enabled: false });
  });

  it("deleting a device or an edge deletes its open incidents and state rows, and deleting a microgrid deletes all of its rows", () => {
    const I = (n: number) => `a4710000-0000-4000-800b-${String(n).padStart(12, "0")}`;
    const r = ownerReport<Record<string, unknown>>(
      [
        `  ${incident({ id: I(1), detector: "gateway-offline", device: F.deviceA, severity: "critical", facts: '{"readings": 3}' })};`,
        `  ${incident({ id: I(2), detector: "gateway-offline", edge: F.edgeA, severity: "critical", facts: '{"readings": 3}' })};`,
        `  ${incident({ id: I(3) })};`,
        `  ${stateRow({ id: I(4), device: F.deviceA })};`,
        `  ${stateRow({ id: I(5), edge: F.edgeA })};`,
        `  ${stateRow({ id: I(6) })};`,
        `  INSERT INTO public.monitoring_rules (microgrid_id, detector, enabled, params) VALUES ('${F.mgA}', 'gateway-offline', true, '{"confirmations": 3, "quietMinutes": 30}') ON CONFLICT DO NOTHING;`,
        `  DELETE FROM public.devices WHERE id = '${F.deviceA}';`,
        val("after_device", `SELECT jsonb_build_object('incidents', (SELECT jsonb_agg(id ORDER BY id) FROM public.monitoring_incidents WHERE microgrid_id = '${F.mgA}'), 'state', (SELECT jsonb_agg(id ORDER BY id) FROM public.monitoring_detector_state WHERE microgrid_id = '${F.mgA}'))`),
        `  DELETE FROM public.edges WHERE id = '${F.edgeA}';`,
        val("after_edge", `SELECT jsonb_build_object('incidents', (SELECT jsonb_agg(id ORDER BY id) FROM public.monitoring_incidents WHERE microgrid_id = '${F.mgA}'), 'state', (SELECT jsonb_agg(id ORDER BY id) FROM public.monitoring_detector_state WHERE microgrid_id = '${F.mgA}'))`),
        `  DELETE FROM public.tenants WHERE microgrid_id = '${F.mgA}';`,
        `  DELETE FROM public.microgrids WHERE id = '${F.mgA}';`,
        val("after_microgrid", `SELECT (SELECT count(*) FROM public.monitoring_incidents WHERE microgrid_id = '${F.mgA}') + (SELECT count(*) FROM public.monitoring_detector_state WHERE microgrid_id = '${F.mgA}') + (SELECT count(*) FROM public.monitoring_rules WHERE microgrid_id = '${F.mgA}')`),
      ].join("\n"),
    );
    expect(r.after_device).toEqual({ incidents: [I(2), I(3)], state: [I(5), I(6)] });
    expect(r.after_edge).toEqual({ incidents: [I(3)], state: [I(6)] });
    expect(r.after_microgrid).toBe(0);
  });
});
