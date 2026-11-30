/* eslint-disable @typescript-eslint/no-explicit-any -- snapshots are edited as plain JSON */
/**
 * operation_capture.test.ts (migration 20261126200000)
 *
 * The operations plugin's capture function (#133 A2-9; docs/investigation-evidence.md
 * E1-E4, E7, § 6 and § 8), against a live local Supabase:
 *   - definitions and privileges: fn_operation_capture is SECURITY DEFINER,
 *     owned by postgres, pinned, executable by authenticated alone (E8); the
 *     shape check is invoker and executable by no API role; the argument and
 *     result pins; a direct INSERT is still refused;
 *   - the guard clauses in their order: a signed-in caller, the arguments,
 *     access, the plugin, a repeated key, the operation's state, E4's
 *     counts, the shape, the window, the size, the budget;
 *   - the attempt key (E4): a repeat returns the stored record whatever the
 *     state, a new key is a new record, one read and three records at most;
 *   - the shape check (E7): real snapshots from the builder are accepted,
 *     and each malformed edit of one is refused by the check that names it;
 *   - the window (O2): another zone, or the other zone value, ends the
 *     operation; bounds on t0 and bins, on a clock-change day too;
 *   - the size count and bound (§ 8), exponent-form values included; the
 *     budget, results counted, and the lock that serializes writers.
 *
 * Evidence an operation already holds is sometimes written as the database
 * owner, where a case needs a state the function cannot reach.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { SignJWT } from "jose";
import { addDaysToDateKey, startOfDayInZone } from "@/lib/timezone/day-key";
import {
  SITE_DAY_ITEM_KEYS,
  SITE_DAY_TOP_KEYS,
  SITE_DAY_UNITS,
  buildRefusedSiteDaySnapshot,
  buildSiteDaySnapshot,
  siteDayEvidenceSchema,
  siteDayRefusal,
} from "@/lib/metering/site-day-evidence";
import { computeSiteDayDetail, type SiteSourceAvailability } from "@/lib/metering/site-operations";
import {
  ALL,
  BIN_MS,
  D1,
  D2,
  D3,
  D4,
  DATE,
  KAMPALA,
  MINUTE,
  NO_PV,
  everyItemRows,
  evidenceOf,
  exampleRows,
  fill,
  samplesAt,
  sourceEvidence,
  type Row,
} from "@/lib/metering/__tests__/site-day-evidence.helpers";
import type { Operation } from "@/lib/types/domain";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  raceAgainstHeldTransaction,
  clientAs,
  LOCAL_SUPABASE_URL,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[operation_capture] SKIP_RLS_TESTS=1 — skipping suite.");
}

const F = {
  orgA: "0c5e0000-0000-4000-8000-00000000000a",
  orgB: "0c5e0000-0000-4000-8000-00000000000b",
  communityA: "0c5e0000-0000-4000-8001-00000000000a",
  communityB: "0c5e0000-0000-4000-8001-00000000000b",
  mgA: "0c5e0000-0000-4000-8002-000000000001",
  mgAUtc: "0c5e0000-0000-4000-8002-000000000002",
  mgALondon: "0c5e0000-0000-4000-8002-000000000003",
  mgB: "0c5e0000-0000-4000-8002-000000000004",
  tenantA: "0c5e0000-0000-4000-8005-00000000000a",
};

const STAMP = Date.now();
const EMAIL = {
  managerA: `opcap-mgr-a-${STAMP}@test.local`,
  managerB: `opcap-mgr-b-${STAMP}@test.local`,
  superAdmin: `opcap-sa-${STAMP}@test.local`,
  tenant: `opcap-tenant-${STAMP}@test.local`,
  noRole: `opcap-norole-${STAMP}@test.local`,
  deletable: `opcap-deletable-${STAMP}@test.local`,
};

let managerA: TestUser;
let managerB: TestUser;
let superAdmin: TestUser;
let tenantUser: TestUser;
let noRole: TestUser;

/** Evidence § 8: the per-record bound and the budget, in bytes. */
const MAX_SIZE = 131_072;
const BUDGET = 41_943_040;
const BALLAST_KEY = "0c5e0000-0000-4000-8009-0000000000ba";

// ── Owner helpers ───────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[operation_capture] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

function ownerRun(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[operation_capture] owner statement failed: ${result.output}`);
}

function operationRow(id: string): Operation | undefined {
  if (!UUID_RE.test(id)) throw new Error(`not a uuid: ${id}`);
  return ownerRows<Operation>(`SELECT * FROM public.operations WHERE id = '${id}'`)[0];
}

interface EvidenceRow {
  id: string;
  operation_id: string;
  microgrid_id: string;
  org_id: string;
  attempt_key: string;
  schema_name: string;
  outcome: "read" | "refused";
  content: unknown;
  size: number;
  captured_by: string | null;
  text_size: number;
}

/** The records an operation holds, oldest first, with the stored text's byte length. */
function evidenceOf_(operationId: string): EvidenceRow[] {
  if (!UUID_RE.test(operationId)) throw new Error(`not a uuid: ${operationId}`);
  return ownerRows<EvidenceRow>(
    `SELECT e.*, octet_length(e.content::text) AS text_size
       FROM public.operation_evidence e
      WHERE e.operation_id = '${operationId}' AND e.attempt_key <> '${BALLAST_KEY}'
      ORDER BY e.captured_at, e.id`,
  );
}

function countEvidence(operationId: string): number {
  return evidenceOf_(operationId).length;
}

/** An owner INSERT of the given refused rows with synthetic content, past the function. */
function ownerInsertEvidence(op: Operation, rows: { key: string; outcome: "read" | "refused" }[]): void {
  const inserts = rows
      .map(
        (r) => `INSERT INTO public.operation_evidence
                  (operation_id, microgrid_id, org_id, attempt_key, schema_name, outcome, content, size)
                VALUES ('${op.id}', '${op.microgrid_id}', '${op.org_id}', '${r.key}', 'site-day-evidence/1',
                        '${r.outcome}', '{"synthetic": true}'::jsonb, 19)`,
      )
      .join(";\n");
  ownerRun(`DO $insert$ BEGIN ${inserts}; END $insert$`);
}

// ── Test helpers ────────────────────────────────────────────────────────

async function insertOrThrow(
  client: SupabaseClient,
  table: string,
  rows: Record<string, unknown> | Record<string, unknown>[],
): Promise<void> {
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[operation_capture] fixture insert failed on ${table}: ${error.message}`);
}

async function setPlugin(orgId: string, enabled: boolean | null): Promise<void> {
  const svc = await serviceClient();
  if (enabled === null) {
    const { error } = await svc.from("mgm_plugins").delete().eq("org_id", orgId).eq("plugin_name", "operations");
    if (error) throw new Error(`[operation_capture] mgm_plugins: ${error.message}`);
    return;
  }
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: orgId, plugin_name: "operations", version: "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[operation_capture] mgm_plugins: ${error.message}`);
}

interface CreateOptions {
  microgridId?: string;
  date?: string;
  tz?: string;
  zone?: "microgrid" | "fallback";
}

let createdSinceCleanup = 0;

/** Creates a running operation, by default for DATE on mgA in Kampala, or throws. */
async function createOp(who: TestUser = managerA, options: CreateOptions = {}): Promise<Operation> {
  // The case that starts the most (every read the builder makes) starts
  // more than ten, none of which it uses again.
  if (createdSinceCleanup >= 8) {
    ownerRun(`DELETE FROM public.operations WHERE org_id IN ('${F.orgA}', '${F.orgB}')`);
    createdSinceCleanup = 0;
  }
  createdSinceCleanup += 1;
  const { data, error } = await who.client.rpc("fn_operation_create", {
    _microgrid_id: options.microgridId ?? F.mgA,
    _window_date: options.date ?? DATE,
    _window_tz: options.tz ?? KAMPALA,
    _window_zone: options.zone ?? "microgrid",
  } as any);
  if (error || !data) throw new Error(`[operation_capture] create failed: ${error?.message}`);
  return data as Operation;
}

type Disposition = "stored" | "repeated" | "operation_failed";
interface CaptureResult {
  disposition: Disposition;
  evidence_id: string | null;
  evidence_outcome: "read" | "refused" | null;
  evidence_size: number | null;
  operation_status: Operation["status"];
  failure_code: Operation["failure_code"];
}

interface CaptureArgs {
  _operation_id: string | null;
  _attempt_key: string | null;
  _outcome: "read" | "refused" | null;
  _content: unknown;
}

function capture(who: SupabaseClient, args: CaptureArgs) {
  return who.rpc("fn_operation_capture", args as any);
}

function captureOf(
  who: SupabaseClient,
  op: Pick<Operation, "id">,
  outcome: "read" | "refused",
  content: unknown,
  key: string = randomUUID(),
) {
  return capture(who, { _operation_id: op.id, _attempt_key: key, _outcome: outcome, _content: content });
}

/** Captures as managerA and returns the answer, or throws with the refusal. */
async function captureOrThrow(
  op: Pick<Operation, "id">,
  outcome: "read" | "refused",
  content: unknown,
  key?: string,
  who: TestUser = managerA,
): Promise<CaptureResult> {
  const { data, error } = await captureOf(who.client, op, outcome, content, key);
  if (error || !data) throw new Error(`[operation_capture] capture failed: ${error?.code} ${error?.message}`);
  return data as CaptureResult;
}

function transition(who: SupabaseClient, operationId: string, to: string, failureCode: string | null = null) {
  return who.rpc("fn_operation_transition", { _operation_id: operationId, _to: to, _failure_code: failureCode } as any);
}

function expectRefusal(
  error: { code?: string; details?: string; message?: string } | null,
  sqlstate: string,
  code: string,
): void {
  expect(error, `expected ${code}`).not.toBeNull();
  expect(error?.code).toBe(sqlstate);
  expect(error?.details).toBe(code);
  expect(error?.message).toMatch(new RegExp(`^${code}:`));
}

function expectShape(error: { code?: string; details?: string; message?: string } | null, check: string): void {
  expectRefusal(error, "22023", "evidence_shape_invalid");
  expect(error?.message).toBe(`evidence_shape_invalid: ${check}`);
}

function expectApiRoleRefused(error: { code?: string; message?: string } | null): void {
  expect(error).not.toBeNull();
  expect(
    error?.code === "42501" ||
      error?.message?.toLowerCase().includes("permission denied") ||
      error?.code === "PGRST202",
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
  return createClient(LOCAL_SUPABASE_URL, testAnonKey()!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function cleanupFixtures(): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc.from("mgm_plugins").delete().in("org_id", [F.orgA, F.orgB]);
  if (error) throw new Error(`[operation_capture] cleanup failed: ${error.message}`);
  await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: Object.values(EMAIL) });
}

// ── Snapshots ───────────────────────────────────────────────────────────

const EXAMPLE_METERS = [D1, D2, D3];
const D4_UNREADABLE = [{ id: D4, reason: "tenant_meter_unreadable" as const }];

const exampleSnapshot = (options: Parameters<typeof evidenceOf>[1] = {}): any =>
  evidenceOf(exampleRows(), { meters: EXAMPLE_METERS, unreadable: D4_UNREADABLE, ...options }).snapshot();
/** A day with every range item and three tenant meters: the base of the edits below. */
const everySnapshot = (options: Parameters<typeof evidenceOf>[1] = {}): any =>
  evidenceOf(everyItemRows(), { meters: EXAMPLE_METERS, ...options }).snapshot();

function fullDayRows(): Map<number, Row> {
  const rows = new Map<number, Row>();
  rows.set(-1, { volts: 230, soc: 60 });
  fill(rows, 0, 287, { volts: 230, soc: 60 });
  return rows;
}

/** A refused read: the snapshot, its sources unless null, and the capability's refusal as § 6 maps it. */
function refusedSnapshot(
  status: number,
  code: string,
  options: { provider?: string | null; sources?: boolean; zone?: { tz: string; zone: "microgrid" | "fallback" } } = {},
): any {
  const refusal = siteDayRefusal(status, code);
  if (refusal.kind !== "evidence") throw new Error("not an evidence refusal");
  return buildRefusedSiteDaySnapshot({
    date: DATE,
    zone: options.zone ?? { tz: KAMPALA, zone: "microgrid" },
    provider: options.provider === undefined ? "openems" : options.provider,
    sources: options.sources ? sourceEvidence(ALL) : null,
    refusal,
  });
}

/** A day of rows read in `tz`, as the builder stores it: `date`'s whole day, however many bins it holds. */
function dayIn(date: string, tz: string, zone: "microgrid" | "fallback" = "microgrid"): any {
  const start = startOfDayInZone(date, tz).getTime();
  const end = startOfDayInZone(addDaysToDateKey(date, 1), tz).getTime();
  const bins = (end - start) / BIN_MS;
  const rows = new Map<number, Row>();
  rows.set(-1, { volts: 230, soc: 60 });
  fill(rows, 0, bins - 1, { volts: 230, soc: 60 });
  const sources: SiteSourceAvailability = {
    battery: true,
    gridMeter: true,
    load: true,
    pv: false,
    houses: false,
    houseMetersUnreadable: 0,
  };
  const { day, detail } = computeSiteDayDetail({
    date,
    timezone: tz,
    samples: samplesAt(rows, NO_PV, [], start, BIN_MS),
    sources,
    resolutionMinutes: 5,
    nowMs: end + 2 * MINUTE,
    houseMeterIds: [],
  });
  return buildSiteDaySnapshot({
    date,
    zone: { tz, zone },
    provider: "synthetic",
    day,
    detail,
    sources: sourceEvidence(NO_PV),
    houseMeters: [],
    unreadableMeters: [],
    unreadableTimestamps: 0,
  });
}

// jsonb's text form, which is what the stored size counts (evidence § 8):
// ", " and ": " separators, and a number written in full where JSON.stringify
// writes an exponent.
function expandNumber(n: number): string {
  const s = String(n);
  if (!s.includes("e")) return s;
  const [mantissa, exponent] = s.split("e");
  const negative = mantissa.startsWith("-");
  const [whole, fraction = ""] = (negative ? mantissa.slice(1) : mantissa).split(".");
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  let out: string;
  if (point <= 0) out = `0.${"0".repeat(-point)}${digits}`;
  else if (point >= digits.length) out = digits + "0".repeat(point - digits.length);
  else out = `${digits.slice(0, point)}.${digits.slice(point)}`;
  return (negative ? "-" : "") + out;
}

function jsonbText(value: unknown, expand = true): string {
  if (value === null) return "null";
  if (typeof value === "number") return expand ? expandNumber(value) : String(value);
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => jsonbText(v, expand)).join(", ")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => `${JSON.stringify(k)}: ${jsonbText(v, expand)}`)
    .join(", ")}}`;
}

const jsonbSize = (value: unknown, expand = true) => Buffer.byteLength(jsonbText(value, expand));

/**
 * `base` with tenant meters added to `meter_readings`, and their component
 * ids lengthened, until its stored text is exactly `target` bytes. Every
 * edit stays inside the shape: the meters are uuid-keyed entries of the
 * stored form.
 */
function withSize(base: any, target: number, expand = true): any {
  const out = structuredClone(base);
  const need = target - jsonbSize(out, expand);
  if (need < 1000) throw new Error(`base is ${jsonbSize(out, expand)} bytes, too near ${target}`);
  const uuid = (i: number) => `e0e0e0e0-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;
  const entry = (i: number, extra: number) => ({
    component: `m${String(i).padStart(4, "0")}${"x".repeat(extra)}`,
    start: [215, 1000],
    end: [287, 1500],
  });
  const probe = structuredClone(out);
  probe.items.meter_readings[uuid(0)] = entry(0, 0);
  const each = jsonbSize(probe, expand) - jsonbSize(out, expand);
  const spare = 59; // a component id of 64 characters at most
  const entries = Math.ceil(need / (each + spare));
  let rest = need - entries * each;
  if (rest < 0) throw new Error("padding does not fit");
  for (let i = 0; i < entries; i++) {
    const extra = Math.min(spare, rest);
    rest -= extra;
    out.items.meter_readings[uuid(i)] = entry(i, extra);
  }
  if (jsonbSize(out, expand) !== target) throw new Error(`padding made ${jsonbSize(out, expand)} bytes, not ${target}`);
  return out;
}

// ── Budget helpers ──────────────────────────────────────────────────────

/**
 * Leaves room for exactly `newSize` more counted bytes (`slack` 0), or one
 * byte too few (`slack` 1), by setting one ballast record on `op` and
 * recomputing the rest of the count in the same statement. The count is the
 * evidence sizes and the result sizes; `withResults: false` leaves the result
 * sizes out of the sum, so the ballast is too small by what they hold.
 */
function setBallast(op: Operation, newSize: number, slack: 0 | 1, withResults = true): void {
  ownerRun(`DO $ballast$
    DECLARE v_evidence bigint; v_results bigint; v_size bigint;
    BEGIN
      DELETE FROM public.operation_evidence WHERE attempt_key = '${BALLAST_KEY}';
      SELECT coalesce(sum(size), 0) INTO v_evidence FROM public.operation_evidence;
      SELECT ${withResults ? "coalesce(sum(result_size), 0)" : "0"} INTO v_results FROM public.operations;
      v_size := ${BUDGET} - v_evidence - v_results - ${newSize} + ${slack};
      IF v_size < 1 THEN RAISE EXCEPTION 'ballast: the budget is already used (%)', v_evidence + v_results; END IF;
      INSERT INTO public.operation_evidence
        (operation_id, microgrid_id, org_id, attempt_key, schema_name, outcome, content, size)
      SELECT id, microgrid_id, org_id, '${BALLAST_KEY}', 'site-day-evidence/1', 'refused', '{"synthetic": true}'::jsonb, v_size::integer
        FROM public.operations WHERE id = '${op.id}';
    END $ballast$`);
}

function clearBallast(): void {
  ownerRun(`DELETE FROM public.operation_evidence WHERE attempt_key = '${BALLAST_KEY}'`);
}

/** Holds the budget lock in a transaction of its own for `seconds`, once it is held. */
const BUDGET_LOCK_KEY = "hashtextextended('mgm.operation_evidence_budget', 0)";

async function holdBudgetLock(seconds: number): Promise<{ done: Promise<void> }> {
  const key = BUDGET_LOCK_KEY;
  const child = spawn("supabase", [
    "db",
    "query",
    "--agent=no",
    "-o",
    "json",
    `DO $hold$ BEGIN PERFORM pg_advisory_xact_lock(${key}); PERFORM pg_sleep(${seconds}); END $hold$`,
  ]);
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`lock holder failed: ${stderr}`))));
  });
  const started = Date.now();
  for (;;) {
    const probe = ownerRows<{ held: number }>(
      `SELECT count(*)::int AS held FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND objsubid = 1
          AND ((classid::bigint << 32) | objid::bigint) = ${key}`,
    );
    if (probe[0]?.held === 1) break;
    if (Date.now() - started > 20_000) throw new Error("the lock holder did not take the budget lock in 20 seconds");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { done };
}

const RESULT_COLUMNS = [
  "disposition",
  "evidence_id",
  "evidence_outcome",
  "evidence_size",
  "operation_status",
  "failure_code",
];

// Owner queries go through the supabase CLI, about a second each, so the
// longer cases take longer than the default five seconds.
desc("20261126200000_operation_capture.sql", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: F.orgA, name: "Operation Capture Org A" },
      { id: F.orgB, name: "Operation Capture Org B" },
    ]);
    await insertOrThrow(svc, "communities", [
      { id: F.communityA, org_id: F.orgA, name: "OC Comm A" },
      { id: F.communityB, org_id: F.orgB, name: "OC Comm B" },
    ]);
    await insertOrThrow(svc, "microgrids", [
      { id: F.mgA, community_id: F.communityA, name: "OC MG A", currency: "UGX", timezone: KAMPALA },
      { id: F.mgAUtc, community_id: F.communityA, name: "OC MG UTC", currency: "UGX", timezone: "UTC" },
      { id: F.mgALondon, community_id: F.communityA, name: "OC MG London", currency: "UGX", timezone: "Europe/London" },
      { id: F.mgB, community_id: F.communityB, name: "OC MG B", currency: "UGX", timezone: KAMPALA },
    ]);
    await insertOrThrow(svc, "tenants", {
      id: F.tenantA,
      microgrid_id: F.mgA,
      display_name: "OC Tenant",
      primary_phone: "+256700000031",
    });

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: F.orgB });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: F.tenantA });
    noRole = await createTestUser({ email: EMAIL.noRole, role: null });

    await setPlugin(F.orgA, true);
    await setPlugin(F.orgB, true);
  }, 120_000);

  // A microgrid holds at most ten running operations (20261126210000), and
  // these cases leave theirs running, so the fixtures' operations are removed
  // once three have been started; a case starts at most four.
  afterEach(() => {
    if (skip || createdSinceCleanup < 3) return;
    ownerRun(`DELETE FROM public.operations WHERE org_id IN ('${F.orgA}', '${F.orgB}')`);
    createdSinceCleanup = 0;
  });

  afterAll(async () => {
    if (skip) return;
    clearBallast();
    await cleanupFixtures();
  }, 60_000);

  // ── Definitions and privileges (E1, E8) ────────────────────────────────

  it("fn_operation_capture is SECURITY DEFINER, owned by postgres, pinned, and executable by authenticated alone", () => {
    const rows = ownerRows<{
      fn: string;
      definer: boolean;
      owner: string;
      config: string;
      authenticated: boolean;
      anon: boolean;
      service_role: boolean;
      public_grants: number;
      args: string;
    }>(
      `SELECT p.oid::regprocedure::text AS fn,
              p.prosecdef AS definer,
              pg_get_userbyid(p.proowner) AS owner,
              p.proconfig::text AS config,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              (SELECT count(*)::int FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_grants,
              p.proargnames::text AS args
         FROM pg_proc p
        WHERE p.oid = 'public.fn_operation_capture(uuid, uuid, public.operation_evidence_outcome, jsonb)'::regprocedure`,
    );
    expect(rows).toEqual([
      {
        fn: "fn_operation_capture(uuid,uuid,operation_evidence_outcome,jsonb)",
        definer: true,
        owner: "postgres",
        config: '{"search_path=public, pg_temp",lock_timeout=15s}',
        authenticated: true,
        anon: false,
        service_role: false,
        public_grants: 0,
        // No caller supplies an actor, an organization, a microgrid, a
        // schema name, a size or a time (O3, E2).
        args: "{_operation_id,_attempt_key,_outcome,_content}",
      },
    ]);
  });

  it("the shape check and its value check are SECURITY INVOKER, pinned, and executable by no API role", () => {
    for (const signature of [
      "public.fn_operation_evidence_shape_error(jsonb, public.operation_evidence_outcome)",
      "public.fn_operation_evidence_value_ok(jsonb, text)",
    ]) {
      const rows = ownerRows<{
        definer: boolean;
        owner: string;
        config: string;
        volatility: string;
        authenticated: boolean;
        anon: boolean;
        service_role: boolean;
        public_grants: number;
      }>(
        `SELECT p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS config,
                p.provolatile::text AS volatility,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
                (SELECT count(*)::int FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_grants
           FROM pg_proc p
          WHERE p.oid = '${signature}'::regprocedure`,
      );
      expect(rows, signature).toEqual([
        {
          definer: false,
          owner: "postgres",
          config: '{"search_path=public, pg_temp"}',
          volatility: "i",
          authenticated: false,
          anon: false,
          service_role: false,
          public_grants: 0,
        },
      ]);
    }
  });

  it("its answer is a composite of six columns, and the dispositions are pinned", () => {
    const columns = ownerRows<{ attname: string }>(
      `SELECT a.attname FROM pg_attribute a
        WHERE a.attrelid = 'public.operation_capture_result'::regclass AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
    ).map((r) => r.attname);
    expect(columns).toEqual(RESULT_COLUMNS);
    const labels = ownerRows<{ enumlabel: string }>(
      `SELECT enumlabel FROM pg_enum WHERE enumtypid = 'public.operation_capture_disposition'::regtype ORDER BY enumsortorder`,
    ).map((r) => r.enumlabel);
    expect(labels).toEqual(["stored", "repeated", "operation_failed"]);
  });

  // E7 keeps the snapshot's top-level keys equal to SITE_DAY_TOP_KEYS and its
  // item keys equal to evidence § 4's table (SITE_DAY_ITEM_KEYS). The first is
  // checked by editing a snapshot, the second by reading the function's body.
  it("the shape check's key lists are the capability's", () => {
    const body = ownerRows<{ def: string }>(
      `SELECT pg_get_functiondef('public.fn_operation_evidence_shape_error(jsonb, public.operation_evidence_outcome)'::regprocedure) AS def`,
    )[0].def;
    const match = /c_item_keys CONSTANT TEXT\[\] := ARRAY\[([^\]]*)\]/i.exec(body);
    if (!match) throw new Error("no c_item_keys in the function");
    expect([...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual([...SITE_DAY_ITEM_KEYS]);
    for (const key of SITE_DAY_TOP_KEYS) expect(body, key).toContain(`'${key}'`);
    for (const key of Object.keys(SITE_DAY_UNITS)) expect(body, key).toContain(`"${key}"`);
  });

  it("the three evidence privileges stay as they were: a direct INSERT is refused for a manager, the service role and anon", async () => {
    const op = await createOp();
    const row = {
      operation_id: op.id,
      microgrid_id: op.microgrid_id,
      org_id: op.org_id,
      attempt_key: randomUUID(),
      schema_name: "site-day-evidence/1",
      outcome: "refused",
      content: refusedSnapshot(503, "METERING_UNAVAILABLE"),
      size: 19,
    };
    for (const client of [managerA.client, await serviceClient(), anonClient()]) {
      const { error } = await client.from("operation_evidence").insert(row);
      expect(error?.code).toBe("42501");
    }
    expect(countEvidence(op.id)).toBe(0);
  });

  // ── Guard clauses, in order ────────────────────────────────────────────

  it("anon and the service role cannot call it, and store nothing", async () => {
    const op = await createOp();
    const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
    expectApiRoleRefused((await captureOf(anonClient(), op, "refused", content)).error);
    expectApiRoleRefused((await captureOf(await serviceClient(), op, "refused", content)).error);
    expect(countEvidence(op.id)).toBe(0);
    expect(operationRow(op.id)?.status).toBe("running");
  });

  it("a token with no user is refused first, whatever the arguments", async () => {
    const op = await createOp();
    const nobody = await noSubjectClient();
    const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
    expectRefusal((await captureOf(nobody, op, "refused", content)).error, "42501", "operations_unauthenticated");
    expectRefusal(
      (await capture(nobody, { _operation_id: null, _attempt_key: null, _outcome: null, _content: null })).error,
      "42501",
      "operations_unauthenticated",
    );
    expect(countEvidence(op.id)).toBe(0);
  });

  it("a missing argument is operation_request_invalid, whoever asks, before access", async () => {
    const op = await createOp();
    const full: CaptureArgs = {
      _operation_id: op.id,
      _attempt_key: randomUUID(),
      _outcome: "refused",
      _content: refusedSnapshot(503, "METERING_UNAVAILABLE"),
    };
    for (const key of Object.keys(full) as (keyof CaptureArgs)[]) {
      for (const who of [managerA, managerB, noRole]) {
        expectRefusal(
          (await capture(who.client, { ...full, [key]: null })).error,
          "22023",
          "operation_request_invalid",
        );
      }
    }
    expect(countEvidence(op.id)).toBe(0);
  });

  it("another organization's manager, a tenant, an account with no role and an unknown operation get the same refusal", async () => {
    const op = await createOp();
    const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
    for (const who of [managerB, tenantUser, noRole]) {
      expectRefusal((await captureOf(who.client, op, "refused", content)).error, "42501", "operations_forbidden");
    }
    expectRefusal(
      (await captureOf(managerA.client, { id: randomUUID() }, "refused", content)).error,
      "42501",
      "operations_forbidden",
    );
    expect(countEvidence(op.id)).toBe(0);
  });

  it("access is checked before the plugin, and the plugin before the attempt key", async () => {
    const op = await createOp();
    const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
    const key = randomUUID();
    expect((await captureOf(managerA.client, op, "refused", content, key)).error).toBeNull();

    await setPlugin(F.orgA, false);
    try {
      expectRefusal((await captureOf(managerA.client, op, "refused", content)).error, "55000", "operations_disabled");
      // A repeat is refused too while the plugin is off (E1).
      expectRefusal((await captureOf(managerA.client, op, "refused", content, key)).error, "55000", "operations_disabled");
      // Without access the plugin's state is not learned, from a repeat either.
      expectRefusal((await captureOf(managerB.client, op, "refused", content, key)).error, "42501", "operations_forbidden");
      expectRefusal((await captureOf(noRole.client, op, "refused", content)).error, "42501", "operations_forbidden");
    } finally {
      await setPlugin(F.orgA, true);
    }
    expect(countEvidence(op.id)).toBe(1);
  });

  it("with no plugin row the plugin is off by default, and nothing is stored", async () => {
    const op = await createOp();
    await setPlugin(F.orgA, null);
    try {
      expectRefusal(
        (await captureOf(managerA.client, op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"))).error,
        "55000",
        "operations_disabled",
      );
    } finally {
      await setPlugin(F.orgA, true);
    }
    expect(countEvidence(op.id)).toBe(0);
  });

  it("an operation that has ended takes no capture, with a new key (E3)", async () => {
    const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
    const cancelled = await createOp();
    expect((await transition(managerA.client, cancelled.id, "cancelled")).error).toBeNull();
    expectRefusal((await captureOf(managerA.client, cancelled, "refused", content)).error, "55000", "operation_not_running");

    const failed = await createOp();
    expect((await transition(managerA.client, failed.id, "failed", "access_refused")).error).toBeNull();
    expectRefusal((await captureOf(managerA.client, failed, "refused", content)).error, "55000", "operation_not_running");

    const completed = await createOp();
    ownerRun(
      `UPDATE public.operations SET status = 'completed', result = '{"synthetic": true}'::jsonb, result_size = 19, ended_at = now()
        WHERE id = '${completed.id}'`,
    );
    expectRefusal((await captureOf(managerA.client, completed, "refused", content)).error, "55000", "operation_not_running");
    for (const op of [cancelled, failed, completed]) expect(countEvidence(op.id)).toBe(0);
  });

  // The evidence table's own trigger refuses a write to an ended operation
  // with the same code, so these carry content the function would otherwise
  // judge differently: the function's own state check is what answers.
  it("an ended operation is refused as not running before its content is judged", async () => {
    const cancelled = await createOp();
    expect((await transition(managerA.client, cancelled.id, "cancelled")).error).toBeNull();
    const failed = await createOp();
    expect((await transition(managerA.client, failed.id, "failed", "access_refused")).error).toBeNull();
    const completed = await createOp();
    ownerRun(
      `UPDATE public.operations SET status = 'completed', result = '{"synthetic": true}'::jsonb, result_size = 19, ended_at = now()
        WHERE id = '${completed.id}'`,
    );
    const otherDay = everySnapshot();
    otherDay.window.date = addDaysToDateKey(DATE, -1);
    const contents: [string, "read" | "refused", unknown][] = [
      ["malformed content", "refused", { not: "a snapshot" }],
      ["a shape the check refuses", "refused", Object.assign(refusedSnapshot(503, "METERING_UNAVAILABLE"), { extra: 1 })],
      ["content over the bound", "read", withSize(everySnapshot(), MAX_SIZE + 1)],
      ["another zone", "read", dayIn(DATE, "Europe/London")],
      ["another day", "read", otherDay],
    ];
    for (const op of [cancelled, failed, completed]) {
      for (const [label, outcome, content] of contents) {
        try {
          expectRefusal((await captureOf(managerA.client, op, outcome, content)).error, "55000", "operation_not_running");
        } catch (cause) {
          throw new Error(`${label}: ${(cause as Error).message}`);
        }
      }
    }
    expect(operationRow(cancelled.id)).toMatchObject({ status: "cancelled", failure_code: null });
    expect(operationRow(failed.id)).toMatchObject({ status: "failed", failure_code: "access_refused" });
    expect(operationRow(completed.id)?.status).toBe("completed");
    for (const op of [cancelled, failed, completed]) expect(countEvidence(op.id)).toBe(0);
  });

  // ── The attempt key (E4) ───────────────────────────────────────────────

  it("a repeat returns the stored record, whatever the operation's state and whatever it carries", async () => {
    const op = await createOp();
    const key = randomUUID();
    const first = await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"), key);
    expect(first).toMatchObject({ disposition: "stored", evidence_outcome: "refused", operation_status: "running" });

    // Running: the same content, other content that is not a snapshot, and
    // another outcome, are all the stored record.
    for (const [outcome, content] of [
      ["refused", refusedSnapshot(503, "METERING_UNAVAILABLE")],
      ["refused", { not: "a snapshot" }],
      ["read", everySnapshot()],
    ] as const) {
      const again = await captureOrThrow(op, outcome, content, key);
      expect(again).toEqual({ ...first, disposition: "repeated" });
    }

    // Ended: the same answer, with the operation's state.
    expect((await transition(managerA.client, op.id, "cancelled")).error).toBeNull();
    const after = await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"), key);
    expect(after).toEqual({ ...first, disposition: "repeated", operation_status: "cancelled" });
    expect(countEvidence(op.id)).toBe(1);
  });

  it("a repeat is answered for the operation it names, and another operation's key is a new one", async () => {
    const one = await createOp();
    const two = await createOp();
    const key = randomUUID();
    const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
    const a = await captureOrThrow(one, "refused", content, key);
    const b = await captureOrThrow(two, "refused", content, key);
    expect(a.disposition).toBe("stored");
    expect(b.disposition).toBe("stored");
    expect(a.evidence_id).not.toBe(b.evidence_id);
  });

  it("a second tab that waits for the first returns the first's record", async () => {
    const op = await createOp();
    const key = randomUUID();
    const { holder, contender } = await raceAgainstHeldTransaction(
      `  PERFORM 1 FROM public.operations WHERE id = '${op.id}' FOR UPDATE;
  INSERT INTO public.operation_evidence (operation_id, microgrid_id, org_id, attempt_key, schema_name, outcome, content, size)
  VALUES ('${op.id}', '${op.microgrid_id}', '${op.org_id}', '${key}', 'site-day-evidence/1', 'refused', '{"synthetic": true}'::jsonb, 19);`,
      () => captureOf(managerA.client, op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"), key),
    );
    expect(holder.ok, holder.output).toBe(true);
    expect(contender.error).toBeNull();
    const stored = evidenceOf_(op.id);
    expect(stored).toHaveLength(1);
    expect(contender.data).toEqual({
      disposition: "repeated",
      evidence_id: stored[0].id,
      evidence_outcome: "refused",
      evidence_size: 19,
      operation_status: "running",
      failure_code: null,
    });
  });

  it("a capture that waits for a concurrent cancel re-reads the row and is refused (E3)", async () => {
    const op = await createOp();
    const { holder, contender } = await raceAgainstHeldTransaction(
      `  PERFORM 1 FROM public.operations WHERE id = '${op.id}' FOR UPDATE;
  UPDATE public.operations SET status = 'cancelled', ended_at = now() WHERE id = '${op.id}';`,
      () => captureOf(managerA.client, op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE")),
    );
    expect(holder.ok, holder.output).toBe(true);
    expectRefusal(contender.error, "55000", "operation_not_running");
    expect(countEvidence(op.id)).toBe(0);
    expect(operationRow(op.id)).toMatchObject({ status: "cancelled", failure_code: null });
  });

  it("a different key is a new attempt, and the third refusal without a read ends the operation", async () => {
    const op = await createOp();
    const first = await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"));
    expect(first).toMatchObject({ disposition: "stored", operation_status: "running", failure_code: null });
    const second = await captureOrThrow(op, "refused", refusedSnapshot(502, "METERING_INVALID_DATA"));
    expect(second).toMatchObject({ disposition: "stored", operation_status: "running", failure_code: null });
    expect(operationRow(op.id)).toMatchObject({ status: "running", ended_at: null, ended_by: null });

    const third = await captureOrThrow(op, "refused", refusedSnapshot(500, "metering_site_day_failed"));
    expect(third).toMatchObject({
      disposition: "stored",
      evidence_outcome: "refused",
      operation_status: "failed",
      failure_code: "no_successful_read",
    });
    expect(new Set([first.evidence_id, second.evidence_id, third.evidence_id]).size).toBe(3);
    expect(countEvidence(op.id)).toBe(3);
    expect(operationRow(op.id)).toMatchObject({
      status: "failed",
      failure_code: "no_successful_read",
      ended_by: managerA.userId,
    });
    expect(operationRow(op.id)?.ended_at).not.toBeNull();

    // The operation has ended: a new key is refused, the stored keys repeat.
    expectRefusal(
      (await captureOf(managerA.client, op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"))).error,
      "55000",
      "operation_not_running",
    );
    const repeat = await captureOrThrow(op, "refused", {}, evidenceOf_(op.id)[0].attempt_key);
    expect(repeat).toMatchObject({ disposition: "repeated", operation_status: "failed", failure_code: "no_successful_read" });
  });

  // Both captures read the operation's records before they reach the budget
  // lock, which another transaction holds, so a lock on the operation that
  // does not exclude another capture lets both read one record and both store
  // a second. With the operation's row held exclusively, the second capture
  // waits for the first, reads two and stores the third, which ends it.
  it("captures with different keys wait for each other on the operation (E3, E4)", async () => {
    const op = await createOp();
    await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"));
    const holder = await holdBudgetLock(5);
    const results = await Promise.all([
      captureOrThrow(op, "refused", refusedSnapshot(502, "METERING_INVALID_DATA")),
      captureOrThrow(op, "refused", refusedSnapshot(500, "metering_site_day_failed")),
    ]);
    await holder.done;
    expect(results.map((r) => r.disposition)).toEqual(["stored", "stored"]);
    expect(results.map((r) => r.operation_status).sort()).toEqual(["failed", "running"]);
    expect(countEvidence(op.id)).toBe(3);
    expect(operationRow(op.id)).toMatchObject({ status: "failed", failure_code: "no_successful_read" });
  });

  it("a read after two refusals is the third record, and nothing is captured after a read", async () => {
    const op = await createOp();
    await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"));
    await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"));
    const key = randomUUID();
    const read = await captureOrThrow(op, "read", everySnapshot(), key);
    expect(read).toMatchObject({ disposition: "stored", evidence_outcome: "read", operation_status: "running", failure_code: null });
    expect(countEvidence(op.id)).toBe(3);

    // Another read and another refusal are refused, even though the operation
    // holds three records; the read's own key repeats.
    expectRefusal((await captureOf(managerA.client, op, "read", everySnapshot())).error, "55000", "operation_read_captured");
    expectRefusal(
      (await captureOf(managerA.client, op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"))).error,
      "55000",
      "operation_read_captured",
    );
    expect(await captureOrThrow(op, "read", everySnapshot(), key)).toEqual({ ...read, disposition: "repeated" });
    expect(countEvidence(op.id)).toBe(3);
    expect(operationRow(op.id)?.status).toBe("running");
  });

  it("a read as the first record is stored and ends nothing", async () => {
    const op = await createOp();
    const result = await captureOrThrow(op, "read", exampleSnapshot());
    expect(result).toMatchObject({ disposition: "stored", evidence_outcome: "read", operation_status: "running" });
    expect(operationRow(op.id)).toMatchObject({ status: "running", ended_at: null });
  });

  // The count is a backstop: an operation that holds three records without a
  // read has ended, so only the table's owner can leave one running.
  it("an operation holding three records without a read is refused, not stored to (E4)", async () => {
    const op = await createOp();
    ownerInsertEvidence(op, [
      { key: randomUUID(), outcome: "refused" },
      { key: randomUUID(), outcome: "refused" },
      { key: randomUUID(), outcome: "refused" },
    ]);
    expectRefusal(
      (await captureOf(managerA.client, op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"))).error,
      "55000",
      "operation_capture_limit",
    );
    expect(countEvidence(op.id)).toBe(3);
    expect(operationRow(op.id)?.status).toBe("running");

    // With a read among them the read is what is reported.
    const withRead = await createOp();
    ownerInsertEvidence(withRead, [
      { key: randomUUID(), outcome: "refused" },
      { key: randomUUID(), outcome: "refused" },
      { key: randomUUID(), outcome: "read" },
    ]);
    expectRefusal(
      (await captureOf(managerA.client, withRead, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"))).error,
      "55000",
      "operation_read_captured",
    );
  });

  // ── What is stored (E2, E5) ────────────────────────────────────────────

  it("stores the record as the caller, with the operation's ids and the counted size", async () => {
    const op = await createOp();
    const content = exampleSnapshot();
    expect(siteDayEvidenceSchema.safeParse(content).success).toBe(true);
    const key = randomUUID();
    const result = await captureOrThrow(op, "read", content, key);
    const rows = evidenceOf_(op.id);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(result).toEqual({
      disposition: "stored",
      evidence_id: row.id,
      evidence_outcome: "read",
      evidence_size: row.size,
      operation_status: "running",
      failure_code: null,
    });
    expect(row).toMatchObject({
      operation_id: op.id,
      microgrid_id: F.mgA,
      org_id: F.orgA,
      attempt_key: key,
      schema_name: "site-day-evidence/1",
      outcome: "read",
      captured_by: managerA.userId,
    });
    // The size is the stored text's byte length, and the content is what was sent.
    expect(row.size).toBe(row.text_size);
    expect(row.size).toBe(jsonbSize(content));
    expect(row.content).toEqual(content);
    // Staff with access read it back through the table's own policy.
    const read = await managerA.client.from("operation_evidence").select("id, size").eq("id", row.id);
    expect(read.data).toEqual([{ id: row.id, size: row.size }]);
  });

  it("a super admin's capture is attributed to them", async () => {
    const op = await createOp(superAdmin);
    await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"), undefined, superAdmin);
    expect(evidenceOf_(op.id)[0].captured_by).toBe(superAdmin.userId);
  });

  it("deleting a user who captured evidence succeeds and nulls the capturer (E5)", async () => {
    const deletable = await createTestUser({ email: EMAIL.deletable, role: "org_manager", scopeId: F.orgA });
    const op = await createOp(deletable);
    await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"), undefined, deletable);
    expect(evidenceOf_(op.id)[0].captured_by).toBe(deletable.userId);
    const svc = await serviceClient();
    const { error } = await svc.auth.admin.deleteUser(deletable.userId);
    expect(error).toBeNull();
    expect(evidenceOf_(op.id)[0].captured_by).toBeNull();
  });

  // ── The shape check (E7): real snapshots are accepted ──────────────────

  const READS: [string, () => any][] = [
    ["the § 4 example: tenant meters, one unreadable", () => exampleSnapshot()],
    ["a day with every range item", () => everySnapshot()],
    ["a day online in every bin", () => evidenceOf(fullDayRows(), { meters: [] }).snapshot()],
    ["no battery", () => exampleSnapshot({ available: { ...NO_PV, battery: false } })],
    ["no grid meter", () => exampleSnapshot({ available: { ...NO_PV, grid: false } })],
    ["no source readable", () => exampleSnapshot({ available: { battery: false, grid: false, load: false, pv: false } })],
    ["a solar meter", () => exampleSnapshot({ available: ALL })],
    ["a provider that counts no dropped timestamps", () => exampleSnapshot({ unreadableTimestamps: null })],
    ["timestamps dropped", () => exampleSnapshot({ unreadableTimestamps: 3 })],
  ];

  const REFUSED: [string, () => any][] = [
    ["a provider outage, sources known", () => refusedSnapshot(503, "METERING_UNAVAILABLE", { sources: true })],
    ["a refusal before a provider was selected", () => refusedSnapshot(503, "metering_site_devices_unavailable", { provider: null })],
    ["mixed edges", () => refusedSnapshot(409, "METERING_CONFIGURATION", { provider: "synthetic" })],
    ["no site devices", () => refusedSnapshot(404, "metering_no_site_devices")],
    ["a majority of unreadable timestamps", () => refusedSnapshot(502, "METERING_UNREADABLE_TIMESTAMPS", { sources: true })],
    ["MGM's own defect", () => refusedSnapshot(500, "metering_site_day_failed")],
    ["a code outside § 6's table", () => refusedSnapshot(418, "teapot")],
    ["a UTC fallback window", () => refusedSnapshot(503, "METERING_UNAVAILABLE", { zone: { tz: "UTC", zone: "fallback" } })],
  ];

  it("accepts every successful read the builder makes, and every refusal", async () => {
    for (const [name, build] of READS) {
      const content = build();
      expect(siteDayEvidenceSchema.safeParse(content).success, `${name} parses`).toBe(true);
      const op = await createOp();
      const result = await captureOrThrow(op, "read", content);
      expect(result, name).toMatchObject({ disposition: "stored", evidence_outcome: "read", operation_status: "running" });
      expect(evidenceOf_(op.id)[0].content, name).toEqual(content);
    }
    for (const [name, build] of REFUSED) {
      const content = build();
      expect(siteDayEvidenceSchema.safeParse(content).success, `${name} parses`).toBe(true);
      // The refusal in the operation's window: UTC fallback refusals are
      // stored for an operation recorded as a fallback.
      const fallback = content.window.zone === "fallback";
      const op = await createOp(managerA, fallback ? { tz: "UTC", zone: "fallback" } : {});
      const result = await captureOrThrow(op, "refused", content);
      expect(result, name).toMatchObject({ disposition: "stored", evidence_outcome: "refused", operation_status: "running" });
      expect(evidenceOf_(op.id)[0].content, name).toEqual(content);
    }
  });

  // ── The shape check (E7): each malformed edit is refused by its check ──

  type Edit = (snapshot: any) => unknown;
  const READ_ITEM_KEYS = [
    "src_battery",
    "src_grid",
    "src_load",
    "src_pv",
    "carry_in",
    "series",
    "timestamps",
    "meter_window",
    "meter_readings",
    "meter_outcomes",
    "summary",
  ];
  const firstMeter = (s: any) => s.items.meter_readings[D1];

  const READ_EDITS: [label: string, check: string, edit: Edit][] = [
    ["a JSON array", "content", () => []],
    ["a JSON string", "content", () => "site-day-evidence/1"],
    ...SITE_DAY_TOP_KEYS.map((key): [string, string, Edit] => [
      `no ${key}`,
      "top_keys",
      (s) => {
        delete s[key];
        return s;
      },
    ]),
    ["an extra top-level key", "top_keys", (s) => ({ ...s, extra: 1 })],
    ["nesting seven levels deep", "depth", (s) => ((s.items.carry_in.deep = { a: { b: { c: { d: { e: 1 } } } } }), s)],
    ["a key with a space", "key", (s) => ((s.window["a b"] = 1), s)],
    ["a key of 65 characters", "key", (s) => ((s.window["k".repeat(65)] = 1), s)],
    ["an empty key", "key", (s) => ((s.window[""] = 1), s)],
    ["another schema name", "schema", (s) => ((s.schema = "site-day-evidence/2"), s)],
    ["a schema that is not a string", "schema", (s) => ((s.schema = 1), s)],
    ["a changed unit", "units", (s) => ((s.units.w = "kW"), s)],
    ["an extra unit", "units", (s) => ((s.units.extra = "x"), s)],
    ["a missing param", "params", (s) => (delete s.params.gridMinV, s)],
    ["an extra param", "params", (s) => ((s.params.extra = 1), s)],
    ["a param that is a string", "params", (s) => ((s.params.gridMinV = "170"), s)],
    ["params that are an array", "params", (s) => ((s.params = []), s)],
    ["calc 0", "by", (s) => ((s.by.calc = 0), s)],
    ["calc 1.5", "by", (s) => ((s.by.calc = 1.5), s)],
    ["calc a string", "by", (s) => ((s.by.calc = "1"), s)],
    ["a provider that is not named", "by", (s) => ((s.by.provider = "acme"), s)],
    ["a null provider on a read", "by", (s) => ((s.by.provider = null), s)],
    ["an extra key in by", "by", (s) => ((s.by.extra = 1), s)],
    ["an extra window key", "window", (s) => ((s.window.extra = 1), s)],
    ["no resolution", "window", (s) => (delete s.window.res, s)],
    ["a date of another shape", "window_date", (s) => ((s.window.date = "2026-11-1"), s)],
    ["a date that is a number", "window_date", (s) => ((s.window.date = 20261110), s)],
    ["an empty zone name", "window_tz", (s) => ((s.window.tz = ""), s)],
    ["a zone name of 65 characters", "window_tz", (s) => ((s.window.tz = "x".repeat(65)), s)],
    ["a zone name that is a number", "window_tz", (s) => ((s.window.tz = 3), s)],
    ["a zone value that is neither", "window_zone", (s) => ((s.window.zone = "utc"), s)],
    ["a resolution of 1", "window_res", (s) => ((s.window.res = 1), s)],
    ["a caveat on a microgrid zone", "window_caveat", (s) => ((s.window.caveat = ["zone_fallback"]), s)],
    ["no caveat on a fallback", "window_caveat", (s) => ((s.window.zone = "fallback"), s)],
    ["another caveat", "window_caveat", (s) => ((s.window.zone = "fallback"), (s.window.caveat = ["other"]), s)],
    ["a read with no t0", "window_read", (s) => (delete s.window.t0, s)],
    ["a read with no bins", "window_read", (s) => (delete s.window.bins, s)],
    ["fractional bins", "window_read", (s) => ((s.window.bins = 288.5), s)],
    ["a t0 that is a string", "window_read", (s) => ((s.window.t0 = "1"), s)],
    ["275 bins", "window_bins", (s) => ((s.window.bins = 275), s)],
    ["301 bins", "window_bins", (s) => ((s.window.bins = 301), s)],
    ["an item key that is not in § 4", "items_keys", (s) => ((s.items.extra = { c: "fact", k: "extra" }), s)],
    ...READ_ITEM_KEYS.map((key): [string, string, Edit] => [
      `a read without ${key}`,
      "items_outcome",
      (s) => {
        delete s.items[key];
        return s;
      },
    ]),
    ["a read holding a read item", "items_outcome", (s) => ((s.items.read = { c: "unavailable", k: "read" }), s)],
    ["an item whose c is not a kind", "item_c", (s) => ((s.items.carry_in.c = "weird"), s)],
    ["an item with no c", "item_c", (s) => (delete s.items.series.c, s)],
    ["an item that is not an object", "item_c", (s) => ((s.items.carry_in = "x"), s)],
    ["an item whose k is another key's", "item_k", (s) => ((s.items.carry_in.k = "series"), s)],
    ["a dark item with another k", "item_k", (s) => ((s.items.dark_cut.k = "no_data"), s)],
    ["a source of another type", "source_type", (s) => ((s.items.src_grid.type = "battery"), s)],
    ["a source device that is not a uuid", "source_ids", (s) => ((s.items.src_battery.device = "d1"), s)],
    ["an edge id with a semicolon", "source_ids", (s) => ((s.items.src_battery.edge = "edge;0"), s)],
    ["an edge id of 65 characters", "source_ids", (s) => ((s.items.src_battery.edge = "e".repeat(65)), s)],
    ["an empty component id", "source_ids", (s) => ((s.items.src_battery.component = ""), s)],
    ["an unavailable source with free text for a reason", "source_reason", (s) => ((s.items.src_pv.reason = "the meter is broken"), s)],
    ["a source that is calculated", "source_c", (s) => ((s.items.src_battery.c = "calculated"), s)],
    ["a series missing", "series_keys", (s) => (delete s.items.series.pvW, s)],
    ["an extra series", "series_keys", (s) => ((s.items.series.extra = null), s)],
    ["a series one value short", "series_values", (s) => (s.items.series.soc.pop(), s)],
    ["a series with a string in it", "series_values", (s) => ((s.items.series.soc[0] = "1"), s)],
    ["a series that is an object", "series_values", (s) => ((s.items.series.soc = {}), s)],
    ["a meter keyed by something that is not a uuid", "meter_readings", (s) => ((s.items.meter_readings["not-a-uuid"] = { ...firstMeter(s) }), s)],
    ["a meter with a component id of free text", "meter_readings", (s) => ((firstMeter(s).component = "a b"), s)],
    ["a meter with no start", "meter_readings", (s) => (delete firstMeter(s).start, s)],
    ["a meter reading of one value", "meter_readings", (s) => ((firstMeter(s).start = [1]), s)],
    ["a meter reading with a string in it", "meter_readings", (s) => ((firstMeter(s).start = [1, "x"]), s)],
    ["a meter outcome that is not one of three", "meter_outcomes", (s) => ((s.items.meter_outcomes[D1] = "late"), s)],
    ["a meter outcome keyed by a name", "meter_outcomes", (s) => ((s.items.meter_outcomes.bad = "no_end"), s)],
    ["a pointer outside the grammar", "pointer", (s) => ((s.items.dark_cut.decidedBy[0].ptr = "/items/summary/darkMin"), s)],
    ["a pointer that is a number", "pointer", (s) => ((s.items.dark_cut.decidedBy[0].ptr = 5), s)],
    ["a pointer to a value it does not repeat", "pointer_target", (s) => ((s.items.dark_cut.decidedBy[0].v += 1), s)],
    ["a pointer past the series", "pointer_target", (s) => ((s.items.dark_cut.decidedBy[0].ptr = "/items/series/gridV/99999"), s)],
    ["a range pointer that repeats a value", "pointer_target", (s) => ((s.items.dark_cut.decidedBy[0].ptr = "/items/dark_lowbat/ranges/0"), s)],
    ["a range pointer past the ranges", "pointer_target", (s) => ((s.items.dark_after_lowbat.decidedBy[0].ptr = "/items/dark_lowbat/ranges/99"), s)],

    // Numbers: a range that keeps what a number prints as short (header item 6).
    ["a number over 1e30", "number_range", (s) => ((s.items.series.loadW[0] = 1.5e30), s)],
    ["a number under -1e30", "number_range", (s) => ((s.items.series.loadW[0] = -1.5e30), s)],
    ["a number under 1e-30 that is not zero", "number_range", (s) => ((s.items.series.loadW[0] = 1e-31), s)],
    ["a param over 1e30", "number_range", (s) => ((s.params.gridMinV = 1e31), s)],
    ["a window start over 1e30", "number_range", (s) => ((s.window.t0 = 1e31), s)],

    // The bodies of the items whose bodies are not their own branch's alone.
    ["an extra key in a source fact", "item_keys", (s) => ((s.items.src_battery.tenantName = "x"), s)],
    ["a source fact without its edge", "item_keys", (s) => (delete s.items.src_battery.edge, s)],
    ["an extra key in an unavailable source", "item_keys", (s) => ((s.items.src_pv.note = "x"), s)],
    ["an extra key in carry_in", "item_keys", (s) => ((s.items.carry_in.note = "x"), s)],
    ["a carry_in without its soc", "item_keys", (s) => (delete s.items.carry_in.soc, s)],
    ["a carry_in that is unavailable", "item_c", (s) => ((s.items.carry_in.c = "unavailable"), s)],
    ["a carry_in of one value", "carry_in", (s) => ((s.items.carry_in.gridV = [-1]), s)],
    ["a carry_in at a position that is not before the day", "carry_in", (s) => ((s.items.carry_in.gridV = [1, 230]), s)],
    ["a carry_in at a fractional position", "carry_in", (s) => ((s.items.carry_in.soc = [-1.5, 10]), s)],
    ["a carry_in value that is a string", "carry_in", (s) => ((s.items.carry_in.soc = [-1, "10"]), s)],
    ["an extra key in timestamps", "item_keys", (s) => ((s.items.timestamps.msg = "x"), s)],
    ["dropped timestamps that are negative", "timestamps", (s) => ((s.items.timestamps.dropped = -1), s)],
    ["dropped timestamps that are fractional", "timestamps", (s) => ((s.items.timestamps.dropped = 0.5), s)],
    ["dropped timestamps that are a string", "timestamps", (s) => ((s.items.timestamps.dropped = "0"), s)],
    ["timestamps unavailable for another reason", "timestamps", (s) => ((s.items.timestamps = { c: "unavailable", k: "timestamps", reason: "other" }), s)],
    ["a timestamps item that is calculated", "item_c", (s) => ((s.items.timestamps.c = "calculated"), s)],
    ["an extra key in a dark item", "item_keys", (s) => ((s.items.dark_cut.note = "x"), s)],
    ["a dark item without its ranges", "item_keys", (s) => (delete s.items.dark_cut.ranges, s)],
    ["a dark item with another key's cause", "dark_cause", (s) => ((s.items.dark_cut.cause = "low_battery"), s)],
    ["a dark item whose cause is free text", "dark_cause", (s) => ((s.items.dark_lowbat.cause = "the_grid_was_cut"), s)],
    ["a dark item with a fact kind", "item_c", (s) => ((s.items.dark_cut.c = "fact"), s)],
    ["a dark item with no ranges", "range_ranges", (s) => ((s.items.dark_cut.ranges = []), s)],
    ["a dark range of a negative minute", "range_ranges", (s) => ((s.items.dark_cut.ranges[0] = [-1, 5]), s)],
    ["a dark range of three values", "range_ranges", (s) => ((s.items.dark_cut.ranges[0] = [1, 5, 9]), s)],
    ["a dark range that is a string", "range_ranges", (s) => ((s.items.dark_cut.ranges[0] = "1-5"), s)],
    ["a dark item whose minutes are a string", "range_ranges", (s) => ((s.items.dark_cut.min = "5"), s)],
    ["deciding readings that are not a list", "range_basis", (s) => ((s.items.dark_cut.decidedBy = "x"), s)],
    ["a deciding reading with another key", "range_basis", (s) => ((s.items.dark_cut.decidedBy[0].note = "x"), s)],
    ["a deciding reading with a string value", "range_basis", (s) => ((s.items.dark_cut.decidedBy[0].v = "230"), s)],
    ["a deciding reading with no value", "range_basis", (s) => (delete s.items.dark_cut.decidedBy[0].v, s)],
    ["a deciding range with a value", "range_basis", (s) => ((s.items.dark_after_lowbat.decidedBy[0].v = 1), s)],
    ["a deciding reading that is a string", "range_basis", (s) => ((s.items.dark_lowbat.decidedBy[0] = "x"), s)],
    ["an unavailable dark item with another reason", "range_input", (s) => ((s.items.dark_cut = { c: "unavailable", k: "dark", cause: "known_cut", reason: "no_idea", in: ["src_grid"] }), s)],
    ["an unavailable dark item resting on nothing", "range_input", (s) => ((s.items.dark_cut = { c: "unavailable", k: "dark", cause: "known_cut", reason: "input_unavailable", in: [] }), s)],
    ["an unavailable dark item resting on a name", "range_input", (s) => ((s.items.dark_cut = { c: "unavailable", k: "dark", cause: "known_cut", reason: "input_unavailable", in: ["the_grid"] }), s)],
    ["an unavailable dark item without its cause", "item_keys", (s) => ((s.items.dark_cut = { c: "unavailable", k: "dark", reason: "input_unavailable", in: ["src_grid"] }), s)],
    ["an extra key in the no-data item", "item_keys", (s) => ((s.items.no_data.note = "x"), s)],
    ["a no-data item without its minutes", "item_keys", (s) => (delete s.items.no_data.min, s)],
    ["a ruled-out entry with another key", "range_basis", (s) => ((s.items.no_data.ruledOut[0].y = 1), s)],
    ["a ruled-out entry without its soc", "range_basis", (s) => (delete s.items.no_data.ruledOut[0].soc, s)],
    ["a ruled-out reading that is a string", "range_basis", (s) => ((s.items.no_data.ruledOut[0].grid = "x"), s)],
    ["a ruled-out reading with another key", "range_basis", (s) => ((s.items.no_data.ruledOut[0].grid = { ptr: "/items/series/gridV/30", v: 230, z: 1 }), s)],
    ["a no-data item with no ranges", "range_ranges", (s) => ((s.items.no_data.ranges = []), s)],
    ["an unavailable no-data item resting on a name", "range_input", (s) => ((s.items.no_data = { c: "unavailable", k: "no_data", reason: "input_unavailable", in: ["x"] }), s)],
    ["an extra key in the meter window", "item_keys", (s) => ((s.items.meter_window.note = "x"), s)],
    ["a meter window start of one value", "meter_window", (s) => ((s.items.meter_window.start = [1]), s)],
    ["a meter window end of a negative bin", "meter_window", (s) => ((s.items.meter_window.end = [-1, 2]), s)],
    ["a meter window that is a fact", "item_c", (s) => ((s.items.meter_window.c = "fact"), s)],
    ["a meter reading at a fractional position", "meter_readings", (s) => ((firstMeter(s).start = [1.5, 10]), s)],
    ["meter readings that are calculated", "item_c", (s) => ((s.items.meter_readings.c = "calculated"), s)],
    ["meter outcomes that are facts", "item_c", (s) => ((s.items.meter_outcomes.c = "fact"), s)],
    ["an extra key in the summary", "item_keys", (s) => ((s.items.summary.note = "x"), s)],
    ["a summary without a figure", "item_keys", (s) => (delete s.items.summary.darkMin, s)],
    ["a summary figure that is a string", "summary", (s) => ((s.items.summary.darkMin = "5"), s)],
    ["a summary figure that is an object", "summary", (s) => ((s.items.summary.lightsOnPct = {}), s)],
    ["a count of left-out meters that is null", "summary", (s) => ((s.items.summary.metersLeftOut = null), s)],
    ["a count of left-out meters that is fractional", "summary", (s) => ((s.items.summary.metersLeftOut = 0.5), s)],
    ["a summary that is unavailable", "item_c", (s) => ((s.items.summary.c = "unavailable"), s)],
  ];

  const REFUSED_EDITS: [label: string, check: string, edit: Edit][] = [
    ["a refusal holding t0", "window_refused", (s) => ((s.window.t0 = 1), s)],
    ["a refusal holding bins", "window_refused", (s) => ((s.window.bins = 288), s)],
    ["a refusal holding the series", "items_outcome", (s) => ((s.items.series = { c: "fact", k: "series" }), s)],
    ["a refusal holding a summary", "items_outcome", (s) => ((s.items.summary = { c: "calculated", k: "summary" }), s)],
    ["a refusal without its read item", "items_outcome", (s) => (delete s.items.read, s)],
    ["a refusal with a read item that is not unavailable", "item_c", (s) => ((s.items.read.c = "weird"), s)],
    ["a refusal whose read item has another k", "item_k", (s) => ((s.items.read.k = "source"), s)],
    ["a refusal that names an unknown provider", "by", (s) => ((s.by.provider = "acme"), s)],
    ["a read item with another key", "item_keys", (s) => ((s.items.read.note = "x"), s)],
    ["a read item without its from", "item_keys", (s) => (delete s.items.read.from, s)],
    ["a read item that is a fact", "item_c", (s) => ((s.items.read.c = "fact"), s)],
    ["a read item whose reason is a number", "read_item", (s) => ((s.items.read.reason = 5), s)],
    ["a read item whose from is a string", "read_item", (s) => ((s.items.read.from = "503"), s)],
    ["a read item whose from has no status", "read_item", (s) => (delete s.items.read.from.status, s)],
    ["a read item whose from has another key", "read_item", (s) => ((s.items.read.from.message = "x"), s)],
    ["a read item whose status is a string", "read_item", (s) => ((s.items.read.from.status = "503"), s)],
    ["a read item whose status is negative", "read_item", (s) => ((s.items.read.from.status = -1), s)],
    ["a read item whose code is a number", "read_item", (s) => ((s.items.read.from.code = 5), s)],
    ["a read item whose reason is free text", "string_chars", (s) => ((s.items.read.reason = "the meter is broken"), s)],
    ["a read item whose code is free text", "string_chars", (s) => ((s.items.read.from.code = "no such code, sorry"), s)],
    ["a read item whose reason is empty", "string_chars", (s) => ((s.items.read.reason = ""), s)],
    ["a zone name of free text", "string_chars", (s) => ((s.window.tz = "Africa Kampala"), s)],
    ["a source device holding text after a uuid", "source_ids", (s) => ((s.items.src_battery.device += " (Jane Roe)"), s)],
    ["a refusal with a number over 1e30", "number_range", (s) => ((s.params.lagMin = 1e31), s)],
  ];

  it("refuses each malformed edit of a read with the check that names it, storing nothing", async () => {
    const base = everySnapshot();
    // The edits below rely on these items being there.
    for (const key of ["dark_cut", "dark_lowbat", "dark_after_lowbat", "no_data", "meter_readings"]) {
      expect(base.items[key], key).toBeDefined();
    }
    expect(base.items.dark_cut.decidedBy[0].ptr).toMatch(/^\/items\//);
    expect(base.items.dark_after_lowbat.decidedBy[0].ptr).toMatch(/^\/items\/dark_lowbat\/ranges\//);
    expect(base.items.meter_readings[D1]).toBeDefined();

    const op = await createOp();
    for (const [label, check, edit] of READ_EDITS) {
      const { error } = await captureOf(managerA.client, op, "read", edit(structuredClone(base)));
      try {
        expectShape(error, check);
      } catch (cause) {
        throw new Error(`${label}: ${(cause as Error).message}`);
      }
    }
    expect(countEvidence(op.id)).toBe(0);
    expect(operationRow(op.id)).toMatchObject({ status: "running", ended_at: null });
  });

  it("refuses an unavailable meters item whose devices are not uuids, and one with none", async () => {
    const base = exampleSnapshot();
    expect(base.items.m_unreadable).toBeDefined();
    const op = await createOp();
    const withDevices = (devices: unknown) => {
      const s = structuredClone(base);
      s.items.m_unreadable.devices = devices;
      return s;
    };
    for (const devices of [[], ["d4"], [4], "x"]) {
      expectShape((await captureOf(managerA.client, op, "read", withDevices(devices))).error, "meters_devices");
    }
    // The reason is the key's, and the body holds no other key.
    const edited = (edit: (s: any) => void) => {
      const s = structuredClone(base);
      edit(s);
      return s;
    };
    expectShape(
      (await captureOf(managerA.client, op, "read", edited((s) => (s.items.m_unreadable.reason = "id_not_storable")))).error,
      "meters_reason",
    );
    expectShape(
      (await captureOf(managerA.client, op, "read", edited((s) => (s.items.m_unreadable.reason = "the_meter_is_broken")))).error,
      "meters_reason",
    );
    expectShape(
      (await captureOf(managerA.client, op, "read", edited((s) => (s.items.m_unreadable.note = "x")))).error,
      "item_keys",
    );
    expectShape(
      (await captureOf(managerA.client, op, "read", edited((s) => (s.items.m_unreadable.c = "fact")))).error,
      "item_c",
    );
    expect(countEvidence(op.id)).toBe(0);
  });

  it("refuses each malformed edit of a refusal with the check that names it, storing nothing", async () => {
    const base = refusedSnapshot(503, "METERING_UNAVAILABLE", { sources: true });
    const op = await createOp();
    for (const [label, check, edit] of REFUSED_EDITS) {
      const { error } = await captureOf(managerA.client, op, "refused", edit(structuredClone(base)));
      try {
        expectShape(error, check);
      } catch (cause) {
        throw new Error(`${label}: ${(cause as Error).message}`);
      }
    }
    expect(countEvidence(op.id)).toBe(0);
  });

  it("the outcome must agree with the content, both ways (E7)", async () => {
    const op = await createOp();
    expectShape((await captureOf(managerA.client, op, "refused", everySnapshot())).error, "window_refused");
    expectShape((await captureOf(managerA.client, op, "read", refusedSnapshot(503, "METERING_UNAVAILABLE"))).error, "window_read");
    expect(countEvidence(op.id)).toBe(0);
  });

  it("a snapshot's top-level keys are exactly the capability's: each one's absence is refused, as is an addition", async () => {
    const op = await createOp();
    for (const key of SITE_DAY_TOP_KEYS) {
      const s = everySnapshot();
      delete s[key];
      expectShape((await captureOf(managerA.client, op, "read", s)).error, "top_keys");
    }
    expect(Object.keys(everySnapshot()).sort()).toEqual([...SITE_DAY_TOP_KEYS].sort());
  });

  it("accepts the unavailable forms of the items, and the numbers at the ends of the range", async () => {
    const base = everySnapshot();
    base.items.dark_cut = { c: "unavailable", k: "dark", cause: "known_cut", reason: "input_unavailable", in: ["src_grid"] };
    base.items.dark_lowbat = {
      c: "unavailable",
      k: "dark",
      cause: "low_battery",
      reason: "input_unavailable",
      in: ["src_battery", "src_grid"],
    };
    base.items.dark_after_lowbat = {
      c: "unavailable",
      k: "dark",
      cause: "after_low_battery",
      reason: "input_unavailable",
      in: ["src_battery", "src_grid"],
    };
    base.items.no_data = { c: "unavailable", k: "no_data", reason: "input_unavailable", in: ["src_battery", "src_grid"] };
    base.items.timestamps = { c: "unavailable", k: "timestamps", reason: "not_reported" };
    expect(siteDayEvidenceSchema.safeParse(base).success).toBe(true);
    expect(await captureOrThrow(await createOp(), "read", base)).toMatchObject({ disposition: "stored" });

    // 1e30 and 1e-30 are in, with their negatives and zero: they print in 32 characters at most.
    const ends = everySnapshot();
    [1e30, -1e30, 1e-30, -1e-30, 0].forEach((n, i) => (ends.items.series.loadW[i] = n));
    const op = await createOp();
    const result = await captureOrThrow(op, "read", ends);
    expect(result.disposition).toBe("stored");
    const [row] = evidenceOf_(op.id);
    expect(row.size).toBe(row.text_size);
    expect(row.size).toBe(jsonbSize(ends));
  });

  it("a stored snapshot holds no free text: the one place a string stays open is a closed word", async () => {
    // The strings that name something (a reason, a code, a zone) are one
    // word of the schema's characters; a sentence or a name with a space is
    // not, wherever it is put, and no item takes a key of its own.
    const op = await createOp();
    const read = everySnapshot();
    read.items.timestamps.msg = "Tenant John Doe, phone 0700000000, unit 4";
    expectShape((await captureOf(managerA.client, op, "read", read)).error, "item_keys");
    const refused = refusedSnapshot(503, "METERING_UNAVAILABLE", { sources: true });
    refused.items.src_battery.tenantName = "Jane Roe";
    expectShape((await captureOf(managerA.client, op, "refused", refused)).error, "item_keys");
    const note = refusedSnapshot(503, "METERING_UNAVAILABLE");
    note.items.read.note = "Tenant John Doe";
    expectShape((await captureOf(managerA.client, op, "refused", note)).error, "item_keys");
    expect(countEvidence(op.id)).toBe(0);
  });

  it("the shape and the date are judged before the zone, and leave the operation running", async () => {
    const op = await createOp();
    const malformed = dayIn(DATE, "Europe/London");
    malformed.items.carry_in.c = "weird";
    expectShape((await captureOf(managerA.client, op, "read", malformed)).error, "item_c");
    const otherDay = dayIn(DATE, "Europe/London");
    otherDay.window.date = addDaysToDateKey(DATE, -1);
    expectShape((await captureOf(managerA.client, op, "read", otherDay)).error, "window_date_mismatch");
    expect(countEvidence(op.id)).toBe(0);
    expect(operationRow(op.id)).toMatchObject({ status: "running", failure_code: null });
  });

  // ── The window (O2) ────────────────────────────────────────────────────

  it("a snapshot dated another day is refused as a shape error, read or refused", async () => {
    const op = await createOp();
    const read = everySnapshot();
    read.window.date = addDaysToDateKey(DATE, -1);
    expectShape((await captureOf(managerA.client, op, "read", read)).error, "window_date_mismatch");
    const refused = refusedSnapshot(503, "METERING_UNAVAILABLE");
    refused.window.date = addDaysToDateKey(DATE, 1);
    expectShape((await captureOf(managerA.client, op, "refused", refused)).error, "window_date_mismatch");
    expect(countEvidence(op.id)).toBe(0);
    expect(operationRow(op.id)?.status).toBe("running");
  });

  async function expectWindowChanged(op: Operation, outcome: "read" | "refused", content: unknown): Promise<void> {
    const before = countEvidence(op.id);
    const result = await captureOrThrow(op, outcome, content);
    expect(result).toEqual({
      disposition: "operation_failed",
      evidence_id: null,
      evidence_outcome: null,
      evidence_size: null,
      operation_status: "failed",
      failure_code: "window_changed",
    });
    expect(countEvidence(op.id)).toBe(before);
    expect(operationRow(op.id)).toMatchObject({ status: "failed", failure_code: "window_changed", ended_by: managerA.userId });
    expect(operationRow(op.id)?.ended_at).not.toBeNull();
    // The status change is committed: the operation takes nothing more.
    expectRefusal(
      (await captureOf(managerA.client, op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"))).error,
      "55000",
      "operation_not_running",
    );
  }

  it("a read in another zone ends the operation as window_changed and stores nothing", async () => {
    await expectWindowChanged(await createOp(), "read", dayIn(DATE, "Europe/London"));
  });

  it("a refusal in another zone ends it the same way", async () => {
    await expectWindowChanged(
      await createOp(),
      "refused",
      refusedSnapshot(503, "METERING_UNAVAILABLE", { zone: { tz: "Europe/London", zone: "microgrid" } }),
    );
  });

  it("the same zone with the other zone value ends it too, either way round", async () => {
    // Stored as UTC, recorded as a microgrid zone; the read says fallback.
    const utc = await createOp(managerA, { microgridId: F.mgAUtc, tz: "UTC", zone: "microgrid" });
    await expectWindowChanged(utc, "read", dayIn(DATE, "UTC", "fallback"));
    // Recorded as a UTC fallback for a valid stored zone (fn_operation_create
    // accepts it); the read says it used the microgrid's zone, Kampala.
    const fallback = await createOp(managerA, { tz: "UTC", zone: "fallback" });
    await expectWindowChanged(fallback, "read", dayIn(DATE, KAMPALA));
    // Recorded as a microgrid zone; the refusal says fallback.
    const refusedFallback = await createOp(managerA, { microgridId: F.mgAUtc, tz: "UTC", zone: "microgrid" });
    await expectWindowChanged(
      refusedFallback,
      "refused",
      refusedSnapshot(503, "METERING_UNAVAILABLE", { zone: { tz: "UTC", zone: "fallback" } }),
    );
  });

  it("the zone is compared before a read's start is judged", async () => {
    const content = dayIn(DATE, "Europe/London");
    content.window.t0 = Date.parse(`${DATE}T00:00:00Z`) + 20 * 3_600_000;
    await expectWindowChanged(await createOp(), "read", content);
  });

  it("stores a read in the operation's zone, a UTC fallback included", async () => {
    const op = await createOp(managerA, { tz: "UTC", zone: "fallback" });
    const content = dayIn(DATE, "UTC", "fallback");
    expect(content.window.caveat).toEqual(["zone_fallback"]);
    expect(await captureOrThrow(op, "read", content)).toMatchObject({ disposition: "stored", operation_status: "running" });
    expect(evidenceOf_(op.id)[0].content).toEqual(content);
  });

  it("holds a read's start to the 26 hours local midnight can lie from the date's UTC midnight, and its bins to 276 to 300", async () => {
    const utcMidnight = Date.parse(`${DATE}T00:00:00Z`);
    const hour = 3_600_000;
    const cases: [number, boolean][] = [
      [utcMidnight - 14 * hour, true],
      [utcMidnight - 14 * hour - 1, false],
      [utcMidnight + 12 * hour, true],
      [utcMidnight + 12 * hour + 1, false],
    ];
    for (const [t0, ok] of cases) {
      const op = await createOp();
      const content = everySnapshot();
      content.window.t0 = t0;
      const { data, error } = await captureOf(managerA.client, op, "read", content);
      if (ok) {
        expect(error, `t0 ${t0 - utcMidnight}`).toBeNull();
        expect((data as CaptureResult).disposition).toBe("stored");
      } else {
        expectShape(error, "window_t0");
        expect(countEvidence(op.id)).toBe(0);
        expect(operationRow(op.id)?.status).toBe("running");
      }
    }
  });

  it("stores a day of 25 hours and a day of 23 hours", async () => {
    for (const [date, bins] of [
      ["2026-10-25", 300],
      ["2026-03-29", 276],
    ] as const) {
      const content = dayIn(date, "Europe/London");
      expect(content.window.bins).toBe(bins);
      const op = await createOp(managerA, { microgridId: F.mgALondon, date, tz: "Europe/London" });
      expect(await captureOrThrow(op, "read", content), date).toMatchObject({
        disposition: "stored",
        evidence_outcome: "read",
        operation_status: "running",
      });
    }
  });

  // ── The size (§ 8) ─────────────────────────────────────────────────────

  it("stores a record of exactly 128 KiB, counted from the stored text", async () => {
    const op = await createOp();
    const content = withSize(everySnapshot(), MAX_SIZE);
    expect(siteDayEvidenceSchema.safeParse(content).success).toBe(true);
    const result = await captureOrThrow(op, "read", content);
    expect(result).toMatchObject({ disposition: "stored", evidence_size: MAX_SIZE, operation_status: "running" });
    const [row] = evidenceOf_(op.id);
    expect(row.size).toBe(MAX_SIZE);
    expect(row.text_size).toBe(MAX_SIZE);
  });

  it("holds every string to one word of ASCII, so the stored text's bytes are its characters", async () => {
    const op = await createOp();
    for (const text of ["é".repeat(50), "the meter is broken", "", "x".repeat(65), "a\nb", "a;b"]) {
      const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
      content.items.read.reason = text;
      expectShape((await captureOf(managerA.client, op, "refused", content)).error, "string_chars");
    }
    expect(countEvidence(op.id)).toBe(0);
    // The longest word, and every character the schema's strings use.
    const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
    content.items.read.reason = "A_b.c:d/e%f-9".padEnd(64, "z");
    await captureOrThrow(op, "refused", content);
    const [row] = evidenceOf_(op.id);
    expect(row.size).toBe(row.text_size);
    expect(row.size).toBe(Buffer.byteLength(jsonbText(content)));
    expect(row.size).toBe(jsonbText(content).length);
  });

  it("a record one byte over ends the operation as evidence_too_large and stores nothing", async () => {
    const op = await createOp();
    // An earlier refusal stays.
    await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"));
    const content = withSize(everySnapshot(), MAX_SIZE + 1);
    const result = await captureOrThrow(op, "read", content);
    expect(result).toEqual({
      disposition: "operation_failed",
      evidence_id: null,
      evidence_outcome: null,
      evidence_size: null,
      operation_status: "failed",
      failure_code: "evidence_too_large",
    });
    expect(countEvidence(op.id)).toBe(1);
    expect(operationRow(op.id)).toMatchObject({ status: "failed", failure_code: "evidence_too_large", ended_by: managerA.userId });
    expect(operationRow(op.id)?.ended_at).not.toBeNull();
    expectRefusal(
      (await captureOf(managerA.client, op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"))).error,
      "55000",
      "operation_not_running",
    );
  });

  it("counts a number written with an exponent as Postgres prints it, which is longer than JSON.stringify's", async () => {
    // 1e-21 is 5 characters in JSON and 23 in jsonb's text.
    expect(String(1e-21)).toBe("1e-21");
    expect(expandNumber(1e-21)).toBe("0.000000000000000000001");
    expect(expandNumber(2.2737367544323206e-13)).toBe("0.00000000000022737367544323206");
    expect(expandNumber(-1.5e21)).toBe("-1500000000000000000000");

    // loadW is a series no pointer points into.
    const withExponents = (count: number) => {
      const s = everySnapshot();
      for (let i = 0; i < count; i++) s.items.series.loadW[i] = 1e-21;
      return s;
    };

    // The count the database makes, for content small enough to store: the
    // stored size is the text's, not the estimate's.
    const small = withExponents(5);
    const op = await createOp();
    const result = await captureOrThrow(op, "read", small);
    const [row] = evidenceOf_(op.id);
    expect(result.evidence_size).toBe(row.text_size);
    expect(row.size).toBe(jsonbSize(small));
    expect(row.size).toBeGreaterThan(jsonbSize(small, false));

    // Content whose JSON.stringify-style estimate is exactly the bound and
    // whose stored text is over it: the database's count decides.
    const content = withSize(withExponents(40), MAX_SIZE, false);
    expect(jsonbSize(content, false)).toBe(MAX_SIZE);
    expect(jsonbSize(content, true)).toBeGreaterThan(MAX_SIZE);
    const over = await createOp();
    expect(await captureOrThrow(over, "read", content)).toMatchObject({
      disposition: "operation_failed",
      failure_code: "evidence_too_large",
    });
    expect(countEvidence(over.id)).toBe(0);
  });

  // A request is a body of JSON text, and jsonb prints a number in full: a
  // few bytes of `1e131000` print as 131 KB. These go in as raw text, since a
  // JavaScript number cannot hold them, and must be refused before anything
  // prints them: unrefused, the first body below prints about a gigabyte.
  async function postRaw(who: TestUser, op: Operation, outcome: "read" | "refused", contentJson: string) {
    const body = `{"_operation_id":"${op.id}","_attempt_key":"${randomUUID()}","_outcome":"${outcome}","_content":${contentJson}}`;
    const response = await fetch(`${LOCAL_SUPABASE_URL}/rest/v1/rpc/fn_operation_capture`, {
      method: "POST",
      headers: { apikey: testAnonKey()!, Authorization: `Bearer ${who.jwt}`, "Content-Type": "application/json" },
      body,
    });
    return { status: response.status, body: (await response.json()) as { code?: string; message?: string; details?: string } };
  }

  it("refuses numbers written to print as gigabytes, before anything is printed, and the database keeps answering", async () => {
    const op = await createOp();
    const bomb = "1e131000";

    const refused = refusedSnapshot(503, "METERING_UNAVAILABLE");
    refused.items.read.pad = new Array(8000).fill("BOMB");
    const refusedJson = JSON.stringify(refused).replaceAll('"BOMB"', bomb);
    expect(refusedJson.length).toBeLessThan(100_000);
    const first = await postRaw(managerA, op, "refused", refusedJson);
    expect(first.status).toBe(400);
    expect(first.body).toMatchObject({ code: "22023", details: "evidence_shape_invalid", message: "evidence_shape_invalid: number_range" });

    // The same in a series of the right length, which the rest of the shape accepts.
    const read = everySnapshot();
    read.items.series.loadW = new Array(read.window.bins).fill("BOMB");
    const second = await postRaw(managerA, op, "read", JSON.stringify(read).replaceAll('"BOMB"', bomb));
    expect(second.status).toBe(400);
    expect(second.body.message).toBe("evidence_shape_invalid: number_range");

    // As a param, a meter reading and a key's value, the other places a number goes.
    const params = everySnapshot();
    params.params.gridMinV = "BOMB";
    const third = await postRaw(managerA, op, "read", JSON.stringify(params).replaceAll('"BOMB"', bomb));
    expect(third.body.message).toBe("evidence_shape_invalid: number_range");
    const negative = everySnapshot();
    negative.items.series.loadW[0] = "BOMB";
    expect((await postRaw(managerA, op, "read", JSON.stringify(negative).replaceAll('"BOMB"', "-1e131000"))).body.message).toBe(
      "evidence_shape_invalid: number_range",
    );
    const tiny = everySnapshot();
    tiny.items.series.loadW[0] = "BOMB";
    expect((await postRaw(managerA, op, "read", JSON.stringify(tiny).replaceAll('"BOMB"', "1e-9000"))).body.message).toBe(
      "evidence_shape_invalid: number_range",
    );

    expect(countEvidence(op.id)).toBe(0);
    expect(operationRow(op.id)).toMatchObject({ status: "running", failure_code: null });
    // The backend is up and the operation takes a real capture.
    expect(await captureOrThrow(op, "read", everySnapshot())).toMatchObject({ disposition: "stored" });
  });

  // A numeric keeps the scale it was written with, zero included, so `0e-16383`
  // is eight characters of JSON that print as 16,385 and sit inside every
  // magnitude bound. Eight thousand of them stay under the 1 MiB gate and,
  // unrefused, print over 130 MB; they must be refused by scale, which is read
  // without printing.
  it("refuses a zero or a short number written with a huge scale, before anything is printed", async () => {
    const op = await createOp();
    const cases: [string, string][] = [
      ["a zero with a large negative exponent", "0e-1000"],
      ["a zero with the largest negative exponent", "0e-16383"],
      ["a negative zero with the largest negative exponent", "-0e-16383"],
      ["a zero written out with sixty zeros", `0.${"0".repeat(60)}`],
      ["a one written with sixty trailing zeros", `1.${"0".repeat(60)}`],
    ];
    for (const [name, literal] of cases) {
      const refused = refusedSnapshot(503, "METERING_UNAVAILABLE");
      refused.items.read.pad = new Array(8000).fill("BOMB");
      const json = JSON.stringify(refused).replaceAll('"BOMB"', literal);
      expect(json.length, name).toBeLessThan(600_000);
      const res = await postRaw(managerA, op, "refused", json);
      expect(res.status, name).toBe(400);
      expect(res.body, name).toMatchObject({ details: "evidence_shape_invalid", message: "evidence_shape_invalid: number_range" });
    }
    // In a series of the right length, as a param and as a window start.
    for (const literal of ["0e-16383", "-0e-16383"]) {
      const read = everySnapshot();
      read.items.series.loadW = new Array(read.window.bins).fill("BOMB");
      expect(
        (await postRaw(managerA, op, "read", JSON.stringify(read).replaceAll('"BOMB"', literal))).body.message,
      ).toBe("evidence_shape_invalid: number_range");
      const param = everySnapshot();
      param.params.gridMinV = "BOMB";
      expect(
        (await postRaw(managerA, op, "read", JSON.stringify(param).replaceAll('"BOMB"', literal))).body.message,
      ).toBe("evidence_shape_invalid: number_range");
    }
    expect(countEvidence(op.id)).toBe(0);
    expect(operationRow(op.id)).toMatchObject({ status: "running", failure_code: null });
    expect(await captureOrThrow(op, "read", everySnapshot())).toMatchObject({ disposition: "stored" });
  });

  // The bound is not tighter than the magnitude's: 1e-30 written with all 17
  // significant digits has scale 46, and the number a provider's double prints
  // as at the bottom of the range must still be stored. One more digit of scale
  // than the bound (49) is not.
  it("stores a number at the bottom of the range with all its digits, and refuses one more digit of scale than the bound", async () => {
    const op = await createOp();
    const atBound = everySnapshot();
    atBound.items.series.loadW[0] = "BOUND";
    const stored = await postRaw(managerA, op, "read", JSON.stringify(atBound).replaceAll('"BOUND"', "1.2345678901234567e-30"));
    expect(stored.status).toBe(200);
    const over = await createOp();
    const justOver = everySnapshot();
    justOver.items.series.loadW[0] = "OVER";
    const refused = await postRaw(managerA, over, "read", JSON.stringify(justOver).replaceAll('"OVER"', `1.${"0".repeat(48)}1`));
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe("evidence_shape_invalid: number_range");
  });

  // The gate is on the argument's binary size, 1 MiB; an array of zeros is
  // twelve bytes each in it and two in the text.
  it("a document over the gate ends the operation as too large without being read, and one under it is read", async () => {
    const padded = (n: number, zone?: { tz: string; zone: "microgrid" | "fallback" }) => {
      const content = refusedSnapshot(503, "METERING_UNAVAILABLE", zone ? { zone } : {});
      content.items.read.junk = new Array(n).fill(0);
      return content;
    };

    // Under the gate (and over the bound on the text): read, and refused by the shape check.
    const under = await createOp();
    expectShape((await captureOf(managerA.client, under, "refused", padded(60_000))).error, "item_keys");
    expect(operationRow(under.id)?.status).toBe("running");

    // Over it: the same document is too large, without the shape check, which would have named a key.
    const over = await createOp();
    expect(await captureOrThrow(over, "refused", padded(120_000))).toEqual({
      disposition: "operation_failed",
      evidence_id: null,
      evidence_outcome: null,
      evidence_size: null,
      operation_status: "failed",
      failure_code: "evidence_too_large",
    });
    expect(countEvidence(over.id)).toBe(0);
    expect(operationRow(over.id)).toMatchObject({ status: "failed", failure_code: "evidence_too_large", ended_by: managerA.userId });

    // It is judged before the zone, which it is not read for.
    const otherZone = await createOp();
    expect(
      await captureOrThrow(otherZone, "refused", padded(120_000, { tz: "Europe/London", zone: "microgrid" })),
    ).toMatchObject({ disposition: "operation_failed", failure_code: "evidence_too_large" });

    // A repeat of a stored key is answered before the gate.
    const op = await createOp();
    const key = randomUUID();
    const stored = await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"), key);
    expect(await captureOrThrow(op, "refused", padded(120_000), key)).toEqual({ ...stored, disposition: "repeated" });
  });

  // ── The budget (§ 8) ───────────────────────────────────────────────────

  it("stores a record that brings the counted bytes to exactly 40 MiB, and ends the operation for one byte more", async () => {
    const ballastOp = await createOp();
    const content = everySnapshot();
    const size = jsonbSize(content);
    try {
      setBallast(ballastOp, size, 0);
      const fits = await createOp();
      const stored = await captureOrThrow(fits, "read", content);
      expect(stored).toMatchObject({ disposition: "stored", evidence_size: size, operation_status: "running" });
      const total = ownerRows<{ n: number }>(
        `SELECT (SELECT coalesce(sum(size), 0) FROM public.operation_evidence)
              + (SELECT coalesce(sum(result_size), 0) FROM public.operations) AS n`,
      )[0].n;
      expect(Number(total)).toBe(BUDGET);

      // One byte more than the budget holds: the same content, a byte short of room.
      clearBallast();
      const full = await createOp();
      await captureOrThrow(full, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"));
      setBallast(ballastOp, size, 1);
      const result = await captureOrThrow(full, "read", content);
      expect(result).toEqual({
        disposition: "operation_failed",
        evidence_id: null,
        evidence_outcome: null,
        evidence_size: null,
        operation_status: "failed",
        failure_code: "evidence_budget_full",
      });
      expect(countEvidence(full.id)).toBe(1);
      expect(operationRow(full.id)).toMatchObject({ status: "failed", failure_code: "evidence_budget_full", ended_by: managerA.userId });
      expect(operationRow(full.id)?.ended_at).not.toBeNull();
      // Refused records count too: the budget refuses them as it refuses a read.
      const refusedOnly = await createOp();
      const refusal = refusedSnapshot(503, "METERING_UNAVAILABLE");
      setBallast(ballastOp, jsonbSize(refusal), 1);
      expect(await captureOrThrow(refusedOnly, "refused", refusal)).toMatchObject({
        disposition: "operation_failed",
        failure_code: "evidence_budget_full",
      });
    } finally {
      clearBallast();
    }
  });

  it("counts the result sizes of other operations against the budget", async () => {
    const ballastOp = await createOp();
    const completed = await createOp();
    ownerRun(
      `UPDATE public.operations SET status = 'completed', result = '{"synthetic": true}'::jsonb, result_size = 5000, ended_at = now()
        WHERE id = '${completed.id}'`,
    );
    const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
    const size = jsonbSize(content);
    try {
      // Room for the record when the result sizes are left out of the sum, not
      // when they are in it: the 5000 bytes of that result decide.
      setBallast(ballastOp, size, 0, false);
      const op = await createOp();
      expect(await captureOrThrow(op, "refused", content)).toMatchObject({
        disposition: "operation_failed",
        failure_code: "evidence_budget_full",
      });
      // And with them counted, the same room fits it.
      setBallast(ballastOp, size, 0, true);
      const fits = await createOp();
      expect(await captureOrThrow(fits, "refused", content)).toMatchObject({ disposition: "stored" });
    } finally {
      clearBallast();
    }
  });

  it("a size over the bound is judged before the budget, and a repeat is answered before either", async () => {
    const ballastOp = await createOp();
    const op = await createOp();
    const key = randomUUID();
    const first = await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"), key);
    try {
      setBallast(ballastOp, 100, 1);
      // A repeat is not a new capture: the budget being full does not matter.
      expect(await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"), key)).toEqual({
        ...first,
        disposition: "repeated",
      });
      // Both too large and over the budget: too large is reported.
      const tooLarge = await createOp();
      const result = await captureOrThrow(tooLarge, "read", withSize(everySnapshot(), MAX_SIZE + 1));
      expect(result).toMatchObject({ disposition: "operation_failed", failure_code: "evidence_too_large" });
    } finally {
      clearBallast();
    }
  });

  it("a capture waits for the budget lock held by another transaction, and then stores", async () => {
    const op = await createOp();
    const holder = await holdBudgetLock(8);
    const capture = captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"));
    // Not the clock: the capture is in the lock's queue, an advisory request
    // that is not granted, while the holder still has it. A capture that did
    // not take the lock would never appear there, and the loop would give up.
    const started = Date.now();
    for (;;) {
      const queue = ownerRows<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
            AND ((classid::bigint << 32) | objid::bigint) = ${BUDGET_LOCK_KEY}`,
      );
      if (queue[0]?.waiting === 1) break;
      if (Date.now() - started > 15_000) throw new Error("the capture never queued on the budget lock");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const result = await capture;
    await holder.done;
    expect(result.disposition).toBe("stored");
  });

  // One transaction that stalls holding the budget lock must not hold up every
  // organization's captures for ever: the function carries its own limit. If
  // the limit moves, header item 9 and CLAUDE.md say 15 seconds.
  it("carries a lock timeout of 15 seconds", () => {
    const rows = ownerRows<{ proconfig: string[] }>(
      `SELECT proconfig FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace AND proname = 'fn_operation_capture'`,
    );
    expect(rows[0].proconfig).toEqual(expect.arrayContaining(["lock_timeout=15s"]));
  });

  it("two captures for the last room store one and end the other operation", async () => {
    const ballastOp = await createOp();
    const content = refusedSnapshot(503, "METERING_UNAVAILABLE");
    const size = jsonbSize(content);
    const one = await createOp();
    const two = await createOp();
    try {
      setBallast(ballastOp, size, 0);
      const results = await Promise.all([
        captureOrThrow(one, "refused", content),
        captureOrThrow(two, "refused", content),
      ]);
      expect(results.map((r) => r.disposition).sort()).toEqual(["operation_failed", "stored"]);
      expect(results.find((r) => r.disposition === "operation_failed")).toMatchObject({ failure_code: "evidence_budget_full" });
      expect(countEvidence(one.id) + countEvidence(two.id)).toBe(1);
    } finally {
      clearBallast();
    }
  });
});
