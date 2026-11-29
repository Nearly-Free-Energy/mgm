/* eslint-disable @typescript-eslint/no-explicit-any -- results are edited as plain JSON */
/**
 * operation_result.test.ts (migration 20261126210000)
 *
 * The operations plugin's result function and retention pass (#133 A2-10;
 * docs/investigation-evidence.md O3, O4, E1, § 5, § 6, § 8), against a live
 * local Supabase:
 *   - definitions and privileges: fn_operation_result is SECURITY DEFINER,
 *     owned by postgres, pinned, executable by authenticated alone (E8); its
 *     helpers are invoker and executable by no API role; fn_operation_create
 *     is still what it was, with its new lock timeout;
 *   - the guard clauses in their order: a signed-in caller, the arguments,
 *     access, the plugin, the operation's state, that evidence exists, the
 *     gate, the shape, the outcome rule, the caps, the size, the citations,
 *     the budget; every refusal leaves the operation running (O3);
 *   - the result's shape (§ 5): each malformed edit is refused by the check
 *     that names it, and the document's own examples are stored;
 *   - the citations (§ 5): an evidence id of this operation and a pointer
 *     that resolves within it;
 *   - the caps and the size: 20 a list, 120 in all, 16 KiB, at and one over;
 *   - hostile JSON: numbers written to print as gigabytes, a zero with a huge
 *     scale, a document over the gate;
 *   - the budget (§ 8): counted with capture's lock, at and one over;
 *   - the retention pass run by create (§ 8): what it ends, what it deletes,
 *     its bounds, and what it never touches;
 *   - the two bounds create gained: a floor on the date, and a limit on the
 *     running operations of a microgrid.
 *
 * Rows an operation holds that the functions cannot make (an old operation, a
 * row past its retention) are written as the database owner.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { SignJWT } from "jose";
import {
  buildRefusedSiteDaySnapshot,
  siteDayRefusal,
} from "@/lib/metering/site-day-evidence";
import {
  ALL,
  D1,
  D2,
  D3,
  D4,
  DATE,
  KAMPALA,
  evidenceOf,
  exampleRows,
  sourceEvidence,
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
  console.log("[operation_result] SKIP_RLS_TESTS=1 — skipping suite.");
}

const F = {
  orgA: "0c5f0000-0000-4000-8000-00000000000a",
  orgB: "0c5f0000-0000-4000-8000-00000000000b",
  communityA: "0c5f0000-0000-4000-8001-00000000000a",
  communityB: "0c5f0000-0000-4000-8001-00000000000b",
  mgA: "0c5f0000-0000-4000-8002-000000000001",
  // The running bound's microgrids: one at its limit, one beside it.
  mgLimit: "0c5f0000-0000-4000-8002-000000000002",
  mgBeside: "0c5f0000-0000-4000-8002-000000000003",
  // Where the retention tests seed their old operations.
  mgSeedA: "0c5f0000-0000-4000-8002-000000000004",
  mgB: "0c5f0000-0000-4000-8002-000000000005",
  tenantA: "0c5f0000-0000-4000-8005-00000000000a",
};

const STAMP = Date.now();
const EMAIL = {
  managerA: `opres-mgr-a-${STAMP}@test.local`,
  managerB: `opres-mgr-b-${STAMP}@test.local`,
  superAdmin: `opres-sa-${STAMP}@test.local`,
  tenant: `opres-tenant-${STAMP}@test.local`,
  noRole: `opres-norole-${STAMP}@test.local`,
};

let managerA: TestUser;
let managerB: TestUser;
let superAdmin: TestUser;
let tenantUser: TestUser;
let noRole: TestUser;

/** Evidence § 5 and § 8: a result's bound and caps, and the budget, in bytes. */
const MAX_RESULT = 16_384;
const BUDGET = 41_943_040;
const BALLAST_KEY = "0c5f0000-0000-4000-8009-0000000000ba";

// ── Owner helpers ───────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[operation_result] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

function ownerRun(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[operation_result] owner statement failed: ${result.output}`);
}

function operationRow(id: string): Operation | undefined {
  if (!UUID_RE.test(id)) throw new Error(`not a uuid: ${id}`);
  return ownerRows<Operation>(`SELECT * FROM public.operations WHERE id = '${id}'`)[0];
}

function idList(ids: string[]): string {
  for (const id of ids) if (!UUID_RE.test(id)) throw new Error(`not a uuid: ${id}`);
  return ids.map((id) => `'${id}'`).join(", ");
}

/** The ids among `ids` that still exist as operations, with their status and failure code. */
function survivors(ids: string[]): { id: string; status: string; failure_code: string | null; ended_by: string | null; ended_at: string | null }[] {
  if (ids.length === 0) return [];
  return ownerRows(
    `SELECT id, status, failure_code, ended_by, ended_at FROM public.operations WHERE id IN (${idList(ids)}) ORDER BY id`,
  );
}

function evidenceCount(operationIds: string[]): number {
  if (operationIds.length === 0) return 0;
  return ownerRows<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.operation_evidence WHERE operation_id IN (${idList(operationIds)}) AND attempt_key <> '${BALLAST_KEY}'`,
  )[0].n;
}

/** Every operation the fixtures hold, with its evidence (the foreign key cascades). */
function purgeOperations(): void {
  ownerRun(`DELETE FROM public.operations WHERE org_id IN ('${F.orgA}', '${F.orgB}')`);
}

// Operations past their retention that earlier runs of this or another suite
// left in the local database would be ended and deleted by the passes below
// and change their counts; the table is test data here.
function purgeOldOperations(): void {
  ownerRun(
    `DELETE FROM public.operations
      WHERE created_at < now() - interval '30 days' OR ended_at < now() - interval '30 days'`,
  );
}

// ── Seeding operations the functions cannot make ────────────────────────

let seedCounter = 0;

interface SeedSpec {
  microgridId: string;
  orgId: string;
  count: number;
  status: "running" | "completed" | "failed" | "cancelled";
  /** Days since the operation ended; for a running operation, since it was created. */
  daysAgo: number;
  /** Extra minutes added to the age, so a seed can be the younger side of a boundary. */
  extraMinutes?: number;
  /** Evidence rows each operation holds, written past the function. */
  evidence?: number;
  failureCode?: string;
}

/**
 * Writes `count` operations as the database owner, oldest first: operation
 * `i` is `count - i` minutes younger than operation 1. A running operation is
 * created `daysAgo` days ago; an ended one ended `daysAgo` days ago and was
 * created five days before that. Returns the ids, oldest first.
 */
function seedOperations(spec: SeedSpec): string[] {
  seedCounter += 1;
  const base = seedCounter * 1000;
  const ids = Array.from({ length: spec.count }, (_, i) => {
    const n = (base + i + 1).toString(16).padStart(12, "0");
    return `0c5f0000-0000-4000-8100-${n}`;
  });
  const evidence = spec.evidence ?? 0;
  const failure = spec.failureCode ? `'${spec.failureCode}'` : "NULL";
  const ended = spec.status !== "running";
  const age = `interval '${spec.daysAgo} days' + interval '${spec.extraMinutes ?? 0} minutes'`;
  ownerRun(`DO $seed$
    DECLARE i integer; v_id uuid; v_created timestamptz; v_ended timestamptz; j integer;
    BEGIN
      FOR i IN 1..${spec.count} LOOP
        v_id := ('0c5f0000-0000-4000-8100-' || lpad(to_hex(${base} + i), 12, '0'))::uuid;
        v_ended := now() - (${age}) - make_interval(mins => ${spec.count} - i);
        v_created := ${ended ? "v_ended - interval '5 days'" : "v_ended"};
        INSERT INTO public.operations (id, microgrid_id, org_id, window_date, window_tz, window_zone, created_at)
        VALUES (v_id, '${spec.microgridId}', '${spec.orgId}', DATE '2026-09-01', 'Africa/Kampala', 'microgrid', v_created);
        FOR j IN 1..${evidence} LOOP
          INSERT INTO public.operation_evidence
            (operation_id, microgrid_id, org_id, attempt_key, schema_name, outcome, content, size)
          VALUES (v_id, '${spec.microgridId}', '${spec.orgId}', gen_random_uuid(), 'site-day-evidence/1', 'refused',
                  '{"synthetic": true}'::jsonb, 19);
        END LOOP;
        ${
          ended
            ? `UPDATE public.operations
                  SET status = '${spec.status}',
                      failure_code = ${failure},
                      result = ${spec.status === "completed" ? `'{"synthetic": true}'::jsonb` : "NULL"},
                      result_size = ${spec.status === "completed" ? "19" : "NULL"},
                      ended_at = v_ended
                WHERE id = v_id;`
            : ""
        }
      END LOOP;
    END $seed$`);
  return ids;
}

// ── Test helpers ────────────────────────────────────────────────────────

async function insertOrThrow(
  client: SupabaseClient,
  table: string,
  rows: Record<string, unknown> | Record<string, unknown>[],
): Promise<void> {
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[operation_result] fixture insert failed on ${table}: ${error.message}`);
}

async function setPlugin(orgId: string, enabled: boolean | null): Promise<void> {
  const svc = await serviceClient();
  if (enabled === null) {
    const { error } = await svc.from("mgm_plugins").delete().eq("org_id", orgId).eq("plugin_name", "operations");
    if (error) throw new Error(`[operation_result] mgm_plugins: ${error.message}`);
    return;
  }
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: orgId, plugin_name: "operations", version: "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[operation_result] mgm_plugins: ${error.message}`);
}

interface CreateOptions {
  microgridId?: string;
  date?: string;
  tz?: string;
  zone?: "microgrid" | "fallback";
}

function createRaw(who: SupabaseClient, options: CreateOptions = {}) {
  return who.rpc("fn_operation_create", {
    _microgrid_id: options.microgridId ?? F.mgA,
    _window_date: options.date ?? DATE,
    _window_tz: options.tz ?? KAMPALA,
    _window_zone: options.zone ?? "microgrid",
  } as any);
}

let createdSinceCleanup = 0;

/** Creates a running operation, by default for DATE on mgA in Kampala, or throws. */
async function createOp(who: TestUser = managerA, options: CreateOptions = {}): Promise<Operation> {
  createdSinceCleanup += 1;
  const { data, error } = await createRaw(who.client, options);
  if (error || !data) throw new Error(`[operation_result] create failed: ${error?.code} ${error?.message}`);
  return data as Operation;
}

function captureOf(who: SupabaseClient, op: Pick<Operation, "id">, outcome: "read" | "refused", content: unknown, key: string = randomUUID()) {
  return who.rpc("fn_operation_capture", { _operation_id: op.id, _attempt_key: key, _outcome: outcome, _content: content } as any);
}

async function captureOrThrow(op: Pick<Operation, "id">, outcome: "read" | "refused", content: unknown): Promise<string> {
  const { data, error } = await captureOf(managerA.client, op, outcome, content);
  if (error || !data) throw new Error(`[operation_result] capture failed: ${error?.code} ${error?.message}`);
  return (data as { evidence_id: string }).evidence_id;
}

function transition(who: SupabaseClient, operationId: string, to: string, failureCode: string | null = null) {
  return who.rpc("fn_operation_transition", { _operation_id: operationId, _to: to, _failure_code: failureCode } as any);
}

function resultOf(who: SupabaseClient, operationId: string | null, result: unknown) {
  return who.rpc("fn_operation_result", { _operation_id: operationId, _result: result } as any);
}

type PgError = { code?: string; details?: string; message?: string } | null;

function expectRefusal(error: PgError, sqlstate: string, code: string): void {
  expect(error, `expected ${code}`).not.toBeNull();
  expect(error?.code).toBe(sqlstate);
  expect(error?.details).toBe(code);
  expect(error?.message).toMatch(new RegExp(`^${code}:`));
}

function expectShape(error: PgError, check: string): void {
  expectRefusal(error, "22023", "result_shape_invalid");
  expect(error?.message).toBe(`result_shape_invalid: ${check}`);
}

function expectCitation(error: PgError, check: "citation_evidence" | "citation_pointer"): void {
  expectRefusal(error, "22023", "result_citation_invalid");
  expect(error?.message).toBe(`result_citation_invalid: ${check}`);
}

function expectTooLarge(error: PgError): void {
  expectRefusal(error, "54000", "result_too_large");
}

function expectApiRoleRefused(error: { code?: string; message?: string } | null): void {
  expect(error).not.toBeNull();
  expect(
    error?.code === "42501" ||
      error?.message?.toLowerCase().includes("permission denied") ||
      error?.code === "PGRST202",
  ).toBe(true);
}

/** The operation is as it was: running, with no result, no end and no actor. */
function expectStillRunning(op: Pick<Operation, "id">): void {
  expect(operationRow(op.id)).toMatchObject({
    status: "running",
    failure_code: null,
    result: null,
    result_size: null,
    ended_at: null,
    ended_by: null,
  });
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
  if (error) throw new Error(`[operation_result] cleanup failed: ${error.message}`);
  await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: Object.values(EMAIL) });
}

// ── Evidence and results ────────────────────────────────────────────────

/** A day with three tenant meters (one counted, one backwards, one with no end) and one unreadable. */
const exampleSnapshot = (): any =>
  evidenceOf(exampleRows(), { meters: [D1, D2, D3], unreadable: [{ id: D4, reason: "tenant_meter_unreadable" as const }] }).snapshot();

function refusedSnapshot(
  status: number,
  code: string,
  zone: { tz: string; zone: "microgrid" | "fallback" } = { tz: KAMPALA, zone: "microgrid" },
): any {
  const refusal = siteDayRefusal(status, code);
  if (refusal.kind !== "evidence") throw new Error("not an evidence refusal");
  return buildRefusedSiteDaySnapshot({
    date: DATE,
    zone,
    provider: "openems",
    sources: sourceEvidence(ALL),
    refusal,
  });
}

interface WithEvidence {
  op: Operation;
  /** The id of the successful read of the example snapshot. */
  e: string;
}

/** A running operation holding the example snapshot's read. */
async function opWithEvidence(options: CreateOptions = {}): Promise<WithEvidence> {
  const op = await createOp(managerA, options);
  const e = await captureOrThrow(op, "read", exampleSnapshot());
  return { op, e };
}

const cite = (e: string, pointer: string) => `${e}#${pointer}`;

/** investigation-evidence.md § 5's first example, for the example snapshot. */
function exampleResult(e: string): any {
  return {
    schema: "site-day-result/1",
    outcome: "escalation",
    escalateTo: "field_technician",
    findings: [
      { cat: "dark_low_battery", cites: [cite(e, "/items/dark_lowbat")] },
      { cat: "dark_known_cut", cites: [cite(e, "/items/dark_cut")] },
      { cat: "no_data", cites: [cite(e, "/items/no_data")] },
      { cat: "meter_backwards", cites: [cite(e, `/items/meter_outcomes/${D2}`)] },
      { cat: "meter_no_reading", cites: [cite(e, `/items/meter_outcomes/${D3}`)] },
      { cat: "meter_unreadable", cites: [cite(e, "/items/m_unreadable")] },
    ],
    hypotheses: [
      {
        code: "gateway_or_link_down",
        finding: 2,
        supports: [cite(e, "/items/no_data/ruledOut/0")],
        against: [],
        confirmBy: "provider_history",
      },
      {
        code: "meter_counter_reset_or_replaced",
        finding: 3,
        supports: [cite(e, `/items/meter_readings/${D2}`)],
        against: [],
        confirmBy: "field_check",
      },
      {
        code: "meter_comms_loss",
        finding: 4,
        supports: [cite(e, `/items/meter_readings/${D1}/end`)],
        against: [],
        confirmBy: "field_check",
      },
    ],
    unavailable: [{ cites: [cite(e, "/items/m_unreadable")] }],
  };
}

/** § 5's second example: one finding, nothing limiting the answer. */
function answeredResult(e: string): any {
  return {
    schema: "site-day-result/1",
    outcome: "answered",
    escalateTo: null,
    findings: [{ cat: "dark_low_battery", cites: [cite(e, "/items/dark_lowbat")] }],
    hypotheses: [],
    unavailable: [],
  };
}

const emptyResult = (outcome: string, escalateTo: string | null = null): any => ({
  schema: "site-day-result/1",
  outcome,
  escalateTo,
  findings: [],
  hypotheses: [],
  unavailable: [],
});

// jsonb's text form, which is what the stored size counts: ", " and ": "
// separators. A result holds no number but small integers, so no number needs
// writing out.
function jsonbText(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(jsonbText).join(", ")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => `${JSON.stringify(k)}: ${jsonbText(v)}`)
    .join(", ")}}`;
}

const jsonbSize = (value: unknown) => Buffer.byteLength(jsonbText(value));

/**
 * An answered result of exactly `target` stored bytes: findings of three
 * categories (20, 20 and 4 citations) whose pointers are `/items` and five
 * tokens, shortened one character at a time from the last until the size
 * is right. The pointers name nothing, so such a result is refused by its
 * citations when it is not by its size.
 */
function sizedResult(e: string, target: number): any {
  const lengths = new Array<number>(44 * 5).fill(64);
  const build = () => {
    const cites = (from: number, to: number) => {
      const out: string[] = [];
      for (let i = from; i < to; i++) {
        const tokens = lengths.slice(i * 5, i * 5 + 5).map((n, k) => `${k}`.padEnd(n, "x"));
        out.push(cite(e, `/items/${tokens.join("/")}`));
      }
      return out;
    };
    return {
      schema: "site-day-result/1",
      outcome: "answered",
      escalateTo: null,
      findings: [
        { cat: "dark_known_cut", cites: cites(0, 20) },
        { cat: "dark_low_battery", cites: cites(20, 40) },
        { cat: "no_data", cites: cites(40, 44) },
      ],
      hypotheses: [],
      unavailable: [],
    };
  };
  let excess = jsonbSize(build()) - target;
  if (excess < 0) throw new Error(`the largest result of this shape is ${jsonbSize(build())} bytes, under ${target}`);
  for (let i = lengths.length - 1; i >= 0 && excess > 0; i--) {
    const cut = Math.min(excess, lengths[i] - 1);
    lengths[i] -= cut;
    excess -= cut;
  }
  const out = build();
  if (jsonbSize(out) !== target) throw new Error(`made ${jsonbSize(out)} bytes, not ${target}`);
  return out;
}

async function postRaw(who: TestUser, op: Pick<Operation, "id">, resultJson: string) {
  const body = `{"_operation_id":"${op.id}","_result":${resultJson}}`;
  const response = await fetch(`${LOCAL_SUPABASE_URL}/rest/v1/rpc/fn_operation_result`, {
    method: "POST",
    headers: { apikey: testAnonKey()!, Authorization: `Bearer ${who.jwt}`, "Content-Type": "application/json" },
    body,
  });
  return { status: response.status, body: (await response.json()) as { code?: string; message?: string; details?: string } };
}

// ── Budget helpers ──────────────────────────────────────────────────────

/**
 * Leaves room for exactly `newSize` more counted bytes (`slack` 0), or one
 * byte too few (`slack` 1), by setting one ballast record on `op` and
 * recomputing the rest of the count in the same statement. `withResults:
 * false` leaves the result sizes out of the sum, so the ballast is too small
 * by what they hold.
 */
function setBallast(op: Pick<Operation, "id">, newSize: number, slack: 0 | 1, withResults = true): void {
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

const BUDGET_LOCK_KEY = "hashtextextended('mgm.operation_evidence_budget', 0)";

/** Holds an advisory lock in a transaction of its own for `seconds`, once it is held, running `then` under it. */
async function holdAdvisoryLock(key: string, seconds: number, then = ""): Promise<{ done: Promise<void> }> {
  const child = spawn("supabase", [
    "db",
    "query",
    "--agent=no",
    "-o",
    "json",
    `DO $hold$ BEGIN PERFORM pg_advisory_xact_lock(${key}); ${then} PERFORM pg_sleep(${seconds}); END $hold$`,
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
    if (Date.now() - started > 20_000) throw new Error("the lock holder did not take its lock in 20 seconds");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { done };
}

/** Polls until one request is queued, not granted, on the advisory lock `key`. */
async function waitForQueuedOn(key: string): Promise<void> {
  const started = Date.now();
  for (;;) {
    const queue = ownerRows<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
          AND ((classid::bigint << 32) | objid::bigint) = ${key}`,
    );
    if (queue[0]?.waiting === 1) return;
    if (Date.now() - started > 15_000) throw new Error("nothing queued on the lock");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const runningKey = (microgridId: string) => `hashtextextended('mgm.operation_running:${microgridId}', 0)`;

const OPERATION_COLUMNS = [
  "id",
  "microgrid_id",
  "org_id",
  "window_date",
  "window_tz",
  "window_zone",
  "status",
  "failure_code",
  "result",
  "result_size",
  "created_by",
  "created_at",
  "ended_by",
  "ended_at",
];

// Owner queries go through the supabase CLI, about a second each, so the
// longer cases take longer than the default five seconds.
desc("20261126210000_operation_result.sql", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: F.orgA, name: "Operation Result Org A" },
      { id: F.orgB, name: "Operation Result Org B" },
    ]);
    await insertOrThrow(svc, "communities", [
      { id: F.communityA, org_id: F.orgA, name: "OR Comm A" },
      { id: F.communityB, org_id: F.orgB, name: "OR Comm B" },
    ]);
    await insertOrThrow(svc, "microgrids", [
      { id: F.mgA, community_id: F.communityA, name: "OR MG A", currency: "UGX", timezone: KAMPALA },
      { id: F.mgLimit, community_id: F.communityA, name: "OR MG Limit", currency: "UGX", timezone: KAMPALA },
      { id: F.mgBeside, community_id: F.communityA, name: "OR MG Beside", currency: "UGX", timezone: KAMPALA },
      { id: F.mgSeedA, community_id: F.communityA, name: "OR MG Seed A", currency: "UGX", timezone: KAMPALA },
      { id: F.mgB, community_id: F.communityB, name: "OR MG B", currency: "UGX", timezone: KAMPALA },
    ]);
    await insertOrThrow(svc, "tenants", {
      id: F.tenantA,
      microgrid_id: F.mgA,
      display_name: "OR Tenant",
      primary_phone: "+256700000032",
    });

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: F.orgB });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: F.tenantA });
    noRole = await createTestUser({ email: EMAIL.noRole, role: null });

    await setPlugin(F.orgA, true);
    await setPlugin(F.orgB, true);
    purgeOldOperations();
  }, 180_000);

  afterAll(async () => {
    if (skip) return;
    clearBallast();
    await cleanupFixtures();
  }, 60_000);

  // A running operation counts against its microgrid's bound of ten, so the
  // operations a test starts are removed once three have been, a test starting
  // at most five (and the bound's own tests, which fill a microgrid on
  // purpose, say so).
  afterEach(() => {
    if (skip) return;
    if (createdSinceCleanup >= 3 || seedCounter > 0) {
      purgeOperations();
      createdSinceCleanup = 0;
      seedCounter = 0;
    }
  });

  // ── Definitions and privileges (E1, E8) ────────────────────────────────

  it("fn_operation_result is SECURITY DEFINER, owned by postgres, pinned, and executable by authenticated alone", () => {
    const rows = ownerRows<Record<string, unknown>>(
      `SELECT p.oid::regprocedure::text AS fn,
              p.prosecdef AS definer,
              pg_get_userbyid(p.proowner) AS owner,
              p.proconfig::text AS config,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              (SELECT count(*)::int FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_grants,
              p.proargnames::text AS args,
              pg_get_function_result(p.oid) AS returns
         FROM pg_proc p
        WHERE p.oid = 'public.fn_operation_result(uuid, jsonb)'::regprocedure`,
    );
    expect(rows).toEqual([
      {
        fn: "fn_operation_result(uuid,jsonb)",
        definer: true,
        owner: "postgres",
        config: '{"search_path=public, pg_temp",lock_timeout=15s}',
        authenticated: true,
        anon: false,
        service_role: false,
        public_grants: 0,
        // No caller supplies an actor, a status, a size or a time (O3, E2).
        args: "{_operation_id,_result}",
        returns: "operations",
      },
    ]);
  });

  it("its helpers are SECURITY INVOKER, pinned, and executable by no API role", () => {
    for (const [signature, volatility] of [
      ["public.fn_operation_result_shape_error(jsonb)", "i"],
      ["public.fn_operation_result_cites_ok(jsonb, boolean)", "i"],
      ["public.fn_operation_pointer_target(jsonb, text)", "i"],
    ]) {
      const rows = ownerRows<Record<string, unknown>>(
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
          volatility,
          authenticated: false,
          anon: false,
          service_role: false,
          public_grants: 0,
        },
      ]);
    }
  });

  it("fn_operation_create keeps its signature, its owner, its pinned search path and its grants", () => {
    const rows = ownerRows<Record<string, unknown>>(
      `SELECT p.oid::regprocedure::text AS fn,
              p.prosecdef AS definer,
              pg_get_userbyid(p.proowner) AS owner,
              p.proconfig::text AS config,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              (SELECT count(*)::int FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_grants,
              p.proargnames::text AS args,
              pg_get_function_result(p.oid) AS returns
         FROM pg_proc p
        WHERE p.oid = 'public.fn_operation_create(uuid, date, text, public.operation_window_zone)'::regprocedure`,
    );
    expect(rows).toEqual([
      {
        fn: "fn_operation_create(uuid,date,text,operation_window_zone)",
        definer: true,
        owner: "postgres",
        config: '{"search_path=public, pg_temp"}',
        authenticated: true,
        anon: false,
        service_role: false,
        public_grants: 0,
        args: "{_microgrid_id,_window_date,_window_tz,_window_zone}",
        returns: "operations",
      },
    ]);
  });

  it("no API role can write a result or an end time directly", async () => {
    const op = await createOp();
    for (const client of [managerA.client, superAdmin.client, await serviceClient(), anonClient()]) {
      const { error } = await client
        .from("operations")
        .update({ status: "completed", result: { schema: "site-day-result/1" }, result_size: 19 } as any)
        .eq("id", op.id);
      // Either permission denied, or no row visible to update, and in both
      // cases nothing changed.
      expect(error === null || error.code === "42501").toBe(true);
    }
    expectStillRunning(op);
  });

  // ── Guard clauses, in order ────────────────────────────────────────────

  it("anon and the service role cannot call it, and the operation stays running", async () => {
    const { op, e } = await opWithEvidence();
    expectApiRoleRefused((await resultOf(anonClient(), op.id, answeredResult(e))).error);
    expectApiRoleRefused((await resultOf(await serviceClient(), op.id, answeredResult(e))).error);
    expectStillRunning(op);
  });

  it("a token with no user is refused first, whatever the arguments", async () => {
    const { op, e } = await opWithEvidence();
    const nobody = await noSubjectClient();
    expectRefusal((await resultOf(nobody, op.id, answeredResult(e))).error, "42501", "operations_unauthenticated");
    expectRefusal((await resultOf(nobody, null, null)).error, "42501", "operations_unauthenticated");
    expectStillRunning(op);
  });

  it("a missing argument is operation_request_invalid, whoever asks, before access", async () => {
    const { op, e } = await opWithEvidence();
    for (const who of [managerA, managerB, noRole]) {
      expectRefusal((await resultOf(who.client, null, answeredResult(e))).error, "22023", "operation_request_invalid");
      expectRefusal((await resultOf(who.client, op.id, null)).error, "22023", "operation_request_invalid");
    }
    expectStillRunning(op);
  });

  it("another organization's manager, a tenant, an account with no role and an unknown operation get the same refusal", async () => {
    const { op, e } = await opWithEvidence();
    for (const who of [managerB, tenantUser, noRole]) {
      expectRefusal((await resultOf(who.client, op.id, answeredResult(e))).error, "42501", "operations_forbidden");
    }
    expectRefusal((await resultOf(managerA.client, randomUUID(), answeredResult(e))).error, "42501", "operations_forbidden");
    expectStillRunning(op);
  });

  it("a super admin may complete any organization's operation", async () => {
    const { op, e } = await opWithEvidence();
    const { data, error } = await resultOf(superAdmin.client, op.id, answeredResult(e));
    expect(error).toBeNull();
    expect(data).toMatchObject({ status: "completed", ended_by: superAdmin.userId });
  });

  it("access is checked before the plugin, and the plugin before the operation's state", async () => {
    const { op, e } = await opWithEvidence();
    const ended = await createOp();
    expect((await transition(managerA.client, ended.id, "cancelled")).error).toBeNull();

    await setPlugin(F.orgA, false);
    try {
      expectRefusal((await resultOf(managerA.client, op.id, answeredResult(e))).error, "55000", "operations_disabled");
      // An ended operation answers for the plugin before its state.
      expectRefusal((await resultOf(managerA.client, ended.id, answeredResult(e))).error, "55000", "operations_disabled");
      // Without access the plugin's state is not learned.
      expectRefusal((await resultOf(managerB.client, op.id, answeredResult(e))).error, "42501", "operations_forbidden");
      expectRefusal((await resultOf(noRole.client, op.id, answeredResult(e))).error, "42501", "operations_forbidden");
    } finally {
      await setPlugin(F.orgA, true);
    }
    expectStillRunning(op);
  });

  it("with no plugin row the plugin is off by default, and the operation stays running", async () => {
    const { op, e } = await opWithEvidence();
    await setPlugin(F.orgA, null);
    try {
      expectRefusal((await resultOf(managerA.client, op.id, answeredResult(e))).error, "55000", "operations_disabled");
    } finally {
      await setPlugin(F.orgA, true);
    }
    expectStillRunning(op);
  });

  it("an operation that has ended takes no result, and its state is judged before the result's content", async () => {
    const { op: cancelled, e } = await opWithEvidence();
    expect((await transition(managerA.client, cancelled.id, "cancelled")).error).toBeNull();
    const { op: failed } = await opWithEvidence();
    expect((await transition(managerA.client, failed.id, "failed", "access_refused")).error).toBeNull();
    const { op: done, e: doneEvidence } = await opWithEvidence();
    expect((await resultOf(managerA.client, done.id, answeredResult(doneEvidence))).error).toBeNull();

    for (const op of [cancelled, failed, done]) {
      expectRefusal((await resultOf(managerA.client, op.id, answeredResult(e))).error, "55000", "operation_not_running");
      // A document that would be refused for its shape and its size is not read.
      expectRefusal((await resultOf(managerA.client, op.id, { nonsense: new Array(12_000).fill(0) })).error, "55000", "operation_not_running");
    }
    expect(operationRow(cancelled.id)).toMatchObject({ status: "cancelled", result: null });
    expect(operationRow(failed.id)).toMatchObject({ status: "failed", failure_code: "access_refused", result: null });
  });

  it("a second result for a completed operation is refused, and the first stands", async () => {
    const { op, e } = await opWithEvidence();
    const first = await resultOf(managerA.client, op.id, answeredResult(e));
    expect(first.error).toBeNull();
    const before = operationRow(op.id);
    expectRefusal((await resultOf(managerA.client, op.id, answeredResult(e))).error, "55000", "operation_not_running");
    expect(operationRow(op.id)).toEqual(before);
  });

  it("an operation with no evidence takes no result, before the result is judged", async () => {
    const op = await createOp();
    const fake = randomUUID();
    expectRefusal((await resultOf(managerA.client, op.id, answeredResult(fake))).error, "55000", "result_evidence_missing");
    expectRefusal((await resultOf(managerA.client, op.id, { nonsense: new Array(12_000).fill(0) })).error, "55000", "result_evidence_missing");
    expectRefusal((await resultOf(managerA.client, op.id, emptyResult("answered"))).error, "55000", "result_evidence_missing");
    expectStillRunning(op);
  });

  it("a refused read is evidence enough, and its result may cite what the refusal holds", async () => {
    const op = await createOp();
    const e = await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"));
    const result = {
      schema: "site-day-result/1",
      outcome: "evidence_limited",
      escalateTo: null,
      findings: [{ cat: "refusal", cites: [cite(e, "/items/read")] }],
      hypotheses: [],
      unavailable: [{ cites: [cite(e, "/items/read")] }],
    };
    const { data, error } = await resultOf(managerA.client, op.id, result);
    expect(error).toBeNull();
    expect(data).toMatchObject({ status: "completed", result });
  });

  // ── What is stored (O3, E2) ────────────────────────────────────────────

  it("stores the result as the caller, completes the operation, and counts its stored size", async () => {
    const { op, e } = await opWithEvidence();
    const result = exampleResult(e);
    const { data, error } = await resultOf(managerA.client, op.id, result);
    expect(error).toBeNull();
    const row = operationRow(op.id)!;
    expect(data).toMatchObject({ id: op.id, status: "completed", result, ended_by: managerA.userId });
    expect(row).toMatchObject({
      status: "completed",
      failure_code: null,
      result,
      ended_by: managerA.userId,
      created_by: managerA.userId,
      microgrid_id: op.microgrid_id,
      org_id: op.org_id,
    });
    expect(String(row.window_date).slice(0, 10)).toBe(op.window_date);
    expect(row.ended_at).not.toBeNull();
    const text = ownerRows<{ n: number }>(`SELECT octet_length(result::text) AS n FROM public.operations WHERE id = '${op.id}'`)[0].n;
    expect(row.result_size).toBe(text);
    expect(row.result_size).toBe(jsonbSize(result));
    // The evidence it rests on is untouched.
    expect(evidenceCount([op.id])).toBe(1);
    // A manager reads it back through the table's own policy.
    const read = await managerA.client.from("operations").select("status, result, result_size").eq("id", op.id).single();
    expect(read.data).toMatchObject({ status: "completed", result_size: text });
  });

  it("stores the answered example, and a day with no findings", async () => {
    const { op, e } = await opWithEvidence();
    expect((await resultOf(managerA.client, op.id, answeredResult(e))).error).toBeNull();
    const { op: clear } = await opWithEvidence();
    const { data, error } = await resultOf(managerA.client, clear.id, emptyResult("answered"));
    expect(error).toBeNull();
    expect(data).toMatchObject({ status: "completed", result: emptyResult("answered") });
  });

  it("a stored result cannot be changed, nor its operation moved, by any writer", async () => {
    // The guard triggers of 20261126190000 hold for the owner too: this
    // migration changes none of them.
    const { op, e } = await opWithEvidence();
    expect((await resultOf(managerA.client, op.id, answeredResult(e))).error).toBeNull();
    const edit = runAsDatabaseOwner(`UPDATE public.operations SET result = '{"synthetic": true}'::jsonb WHERE id = '${op.id}'`);
    expect(edit.ok).toBe(false);
    expect(edit.output).toContain("operation_immutable");
    const move = runAsDatabaseOwner(`UPDATE public.operations SET status = 'cancelled', result = NULL, result_size = NULL WHERE id = '${op.id}'`);
    expect(move.ok).toBe(false);
    expect(move.output).toContain("operation_transition_refused");
    expect(operationRow(op.id)?.status).toBe("completed");
  });

  // ── The shape (§ 5) ────────────────────────────────────────────────────

  it("refuses each malformed edit with the check that names it, leaving the operation running", async () => {
    const { op, e } = await opWithEvidence();
    const base = () => exampleResult(e);
    const edit = (fn: (r: any) => void): any => {
      const r = base();
      fn(r);
      return r;
    };
    const longToken = "x".repeat(65);
    const cases: [string, any, string][] = [
      ["a result that is not an object", [], "result"],
      ["a string", "text", "result"],
      ["a number", 0, "result"],
      ["a missing key", edit((r) => delete r.unavailable), "top_keys"],
      ["an extra key", edit((r) => (r.note = "free text")), "top_keys"],
      ["another schema", edit((r) => (r.schema = "site-day-result/2")), "schema"],
      ["an unknown outcome", edit((r) => (r.outcome = "done")), "outcome"],
      ["a number as the outcome", edit((r) => (r.outcome = 1)), "outcome"],
      ["an unknown role", edit((r) => (r.escalateTo = "nobody")), "escalate_to"],
      ["a role with a trailing space", edit((r) => (r.escalateTo = "field_technician ")), "escalate_to"],
      ["findings that are an object", edit((r) => (r.findings = {})), "findings"],
      ["a finding with an extra key", edit((r) => (r.findings[0].note = "x")), "findings"],
      ["a finding with no cites", edit((r) => delete r.findings[0].cites), "findings"],
      ["a finding that is a string", edit((r) => (r.findings[0] = "dark")), "findings"],
      ["an unknown category", edit((r) => (r.findings[0].cat = "dark")), "finding_cat"],
      ["a category that is free text", edit((r) => (r.findings[0].cat = "the lights were off")), "finding_cat"],
      ["a category twice", edit((r) => (r.findings[1].cat = "dark_low_battery")), "finding_cat"],
      ["a finding that cites nothing", edit((r) => (r.findings[0].cites = [])), "finding_cites"],
      ["cites that are a string", edit((r) => (r.findings[0].cites = "x")), "finding_cites"],
      ["a citation that is a number", edit((r) => (r.findings[0].cites = [5])), "finding_cites"],
      ["a citation with an uppercase id", edit((r) => (r.findings[0].cites = [cite(e.toUpperCase(), "/items/dark_lowbat")])), "finding_cites"],
      ["a citation with no pointer", edit((r) => (r.findings[0].cites = [e])), "finding_cites"],
      ["a citation with no id", edit((r) => (r.findings[0].cites = ["#/items/dark_lowbat"])), "finding_cites"],
      ["a citation into the window", edit((r) => (r.findings[0].cites = [cite(e, "/window/date")])), "finding_cites"],
      ["a citation of the items alone", edit((r) => (r.findings[0].cites = [cite(e, "/items")])), "finding_cites"],
      ["a citation with a trailing slash", edit((r) => (r.findings[0].cites = [cite(e, "/items/dark_lowbat/")])), "finding_cites"],
      ["a citation with an empty token", edit((r) => (r.findings[0].cites = [cite(e, "/items//dark_lowbat")])), "finding_cites"],
      ["a citation with a dot", edit((r) => (r.findings[0].cites = [cite(e, "/items/dark.lowbat")])), "finding_cites"],
      ["a citation with an escape", edit((r) => (r.findings[0].cites = [cite(e, "/items/dark~0lowbat")])), "finding_cites"],
      ["a citation of six tokens", edit((r) => (r.findings[0].cites = [cite(e, "/items/a/b/c/d/e/f")])), "finding_cites"],
      ["a citation with a token of 65 characters", edit((r) => (r.findings[0].cites = [cite(e, `/items/${longToken}`)])), "finding_cites"],
      ["a citation with text after it", edit((r) => (r.findings[0].cites = [`${cite(e, "/items/dark_lowbat")} and more`])), "finding_cites"],
      ["hypotheses that are an object", edit((r) => (r.hypotheses = {})), "hypotheses"],
      ["a hypothesis with an extra key", edit((r) => (r.hypotheses[0].note = "x")), "hypotheses"],
      ["a hypothesis with no against", edit((r) => delete r.hypotheses[0].against), "hypotheses"],
      ["an unknown hypothesis code", edit((r) => (r.hypotheses[0].code = "bad_luck")), "hypothesis_code"],
      ["a hypothesis code twice", edit((r) => (r.hypotheses[1].code = "gateway_or_link_down")), "hypothesis_code"],
      ["a finding index that is a string", edit((r) => (r.hypotheses[0].finding = "2")), "hypothesis_finding"],
      ["a finding index past the findings", edit((r) => (r.hypotheses[0].finding = 6)), "hypothesis_finding"],
      ["a finding index of another category", edit((r) => (r.hypotheses[0].finding = 0)), "hypothesis_finding"],
      ["supports that are empty", edit((r) => (r.hypotheses[0].supports = [])), "hypothesis_supports"],
      ["supports that are not citations", edit((r) => (r.hypotheses[0].supports = ["the gateway"])), "hypothesis_supports"],
      ["against that is not a list", edit((r) => (r.hypotheses[0].against = "x")), "hypothesis_against"],
      ["against that is not a citation", edit((r) => (r.hypotheses[0].against = ["x"])), "hypothesis_against"],
      ["an unknown confirmation", edit((r) => (r.hypotheses[0].confirmBy = "telepathy")), "hypothesis_confirm_by"],
      ["unavailable that is an object", edit((r) => (r.unavailable = {})), "unavailable"],
      ["an unavailable entry with an extra key", edit((r) => (r.unavailable[0].note = "x")), "unavailable"],
      ["an unavailable entry with no cites", edit((r) => (r.unavailable[0] = {})), "unavailable"],
      ["an unavailable entry that cites nothing", edit((r) => (r.unavailable[0].cites = [])), "unavailable_cites"],
      ["a fifth level of nesting", edit((r) => (r.findings[0].cites = [[cite(e, "/items/dark_lowbat")]])), "depth"],
      ["an index of nine", edit((r) => (r.hypotheses[0].finding = 9)), "number_range"],
      ["a negative index", edit((r) => (r.hypotheses[0].finding = -1)), "number_range"],
      ["a fractional index", edit((r) => (r.hypotheses[0].finding = 2.5)), "number_range"],
      ["a number among the citations, in range", edit((r) => r.findings[0].cites.push(0)), "finding_cites"],
      ["a number among the citations, out of range", edit((r) => r.findings[0].cites.push(9)), "number_range"],
    ];
    for (const [name, result, check] of cases) {
      const { error } = await resultOf(managerA.client, op.id, result);
      expect(error?.message, name).toBe(`result_shape_invalid: ${check}`);
      expect(error?.code, name).toBe("22023");
      expect(error?.details, name).toBe("result_shape_invalid");
    }
    expectStillRunning(op);
    // And the unedited base is accepted by the same operation.
    expect((await resultOf(managerA.client, op.id, base())).error).toBeNull();
  });

  it("holds a result to no free text: a message in any place a string goes is refused", async () => {
    const { op, e } = await opWithEvidence();
    const withText = (fn: (r: any) => void) => {
      const r = exampleResult(e);
      fn(r);
      return r;
    };
    expectShape((await resultOf(managerA.client, op.id, withText((r) => (r.findings[0].cites[0] = "The site was dark from 19:00")))).error, "finding_cites");
    expectShape((await resultOf(managerA.client, op.id, withText((r) => (r.findings[0].cat = "dark because the battery was empty")))).error, "finding_cat");
    expectShape((await resultOf(managerA.client, op.id, withText((r) => (r.hypotheses[0].confirmBy = "ask the vendor")))).error, "hypothesis_confirm_by");
    expectShape((await resultOf(managerA.client, op.id, withText((r) => (r.schema = "site-day-result/1 (draft)")))).error, "schema");
    expectStillRunning(op);
  });

  it("every closed list of § 5 is accepted in full: a finding for each category, each role, each code", async () => {
    const cats = [
      "dark_known_cut",
      "dark_low_battery",
      "no_data",
      "meter_no_reading",
      "meter_backwards",
      "unreadable_timestamps",
      "source_unreadable",
      "meter_unreadable",
      "refusal",
    ];
    const everyList = (e: string, role: string): any => ({
      schema: "site-day-result/1",
      outcome: "escalation",
      escalateTo: role,
      findings: cats.map((cat) => ({ cat, cites: [cite(e, "/items/dark_lowbat")] })),
      hypotheses: [
        { code: "gateway_or_link_down", finding: 2, supports: [cite(e, "/items/no_data")], against: [], confirmBy: "ems_vendor" },
        { code: "gap_from_unreadable_timestamps", finding: 2, supports: [cite(e, "/items/timestamps")], against: [], confirmBy: "provider_history" },
        { code: "meter_comms_loss", finding: 3, supports: [cite(e, "/items/meter_readings")], against: [], confirmBy: "field_check" },
        { code: "meter_counter_reset_or_replaced", finding: 4, supports: [cite(e, "/items/meter_readings")], against: [], confirmBy: "field_check" },
      ],
      unavailable: [],
    });
    for (const role of ["mgm_maintainer", "ems_vendor", "field_technician"]) {
      const probe = await opWithEvidence();
      expect((await resultOf(managerA.client, probe.op.id, everyList(probe.e, role))).error, role).toBeNull();
    }
  });

  // ── The outcome rule (§ 5) ─────────────────────────────────────────────

  it("an outcome of escalation is exactly a result that names a role", async () => {
    const { op, e } = await opWithEvidence();
    expectShape((await resultOf(managerA.client, op.id, { ...answeredResult(e), outcome: "escalation" })).error, "outcome_escalation");
    expectShape((await resultOf(managerA.client, op.id, { ...answeredResult(e), escalateTo: "ems_vendor" })).error, "outcome_escalation");
    expectShape((await resultOf(managerA.client, op.id, { ...emptyResult("evidence_limited"), escalateTo: "ems_vendor" })).error, "outcome_escalation");
    expectShape((await resultOf(managerA.client, op.id, emptyResult("escalation"))).error, "outcome_escalation");
    expectStillRunning(op);
    // And an escalation that names a role is stored whatever else it holds.
    expect((await resultOf(managerA.client, op.id, emptyResult("escalation", "ems_vendor"))).error).toBeNull();
  });

  it("an answer is refused while the unavailable list is not empty, a hypothesis is contested, or the window fell back", async () => {
    const { op, e } = await opWithEvidence();
    const unavailable = { ...answeredResult(e), unavailable: [{ cites: [cite(e, "/items/m_unreadable")] }] };
    expectShape((await resultOf(managerA.client, op.id, unavailable)).error, "outcome_answered");

    const contested = exampleResult(e);
    contested.outcome = "answered";
    contested.escalateTo = null;
    contested.unavailable = [];
    contested.hypotheses[0].against = [cite(e, "/items/no_data")];
    expectShape((await resultOf(managerA.client, op.id, contested)).error, "outcome_answered");
    expectStillRunning(op);

    // A window that fell back to UTC limits the answer (§ 5).
    const fallback = await createOp(managerA, { tz: "UTC", zone: "fallback" });
    await captureOrThrow(fallback, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE", { tz: "UTC", zone: "fallback" }));
    expectShape((await resultOf(managerA.client, fallback.id, emptyResult("answered"))).error, "outcome_answered");
    expectStillRunning(fallback);
    expect((await resultOf(managerA.client, fallback.id, emptyResult("evidence_limited"))).error).toBeNull();
  });

  it("a limited outcome is refused when nothing limits the answer, and accepted for each thing that does", async () => {
    const { op, e } = await opWithEvidence();
    expectShape((await resultOf(managerA.client, op.id, emptyResult("evidence_limited"))).error, "outcome_limited");
    expectShape(
      (await resultOf(managerA.client, op.id, { ...answeredResult(e), outcome: "evidence_limited" })).error,
      "outcome_limited",
    );
    expectStillRunning(op);

    const unavailable = { ...answeredResult(e), outcome: "evidence_limited", unavailable: [{ cites: [cite(e, "/items/m_unreadable")] }] };
    expect((await resultOf(managerA.client, op.id, unavailable)).error).toBeNull();

    const { op: contestedOp, e: ce } = await opWithEvidence();
    const contested = {
      schema: "site-day-result/1",
      outcome: "evidence_limited",
      escalateTo: null,
      findings: [{ cat: "no_data", cites: [cite(ce, "/items/no_data")] }],
      hypotheses: [
        { code: "gateway_or_link_down", finding: 0, supports: [cite(ce, "/items/no_data/ruledOut/0")], against: [cite(ce, "/items/timestamps")], confirmBy: "provider_history" },
      ],
      unavailable: [],
    };
    expect((await resultOf(managerA.client, contestedOp.id, contested)).error).toBeNull();
  });

  it("the shape is judged before the outcome rule", async () => {
    const { op, e } = await opWithEvidence();
    const bad = { ...answeredResult(e), outcome: "escalation", findings: [{ cat: "nope", cites: [cite(e, "/items/dark_lowbat")] }] };
    expectShape((await resultOf(managerA.client, op.id, bad)).error, "finding_cat");
  });

  // ── The citations (§ 5) ────────────────────────────────────────────────

  it("a citation names an evidence record of this operation, or is refused the same way whoever's it is", async () => {
    const { op, e } = await opWithEvidence();
    const other = await opWithEvidence();
    const withCite = (id: string) => ({ ...answeredResult(e), findings: [{ cat: "dark_low_battery", cites: [cite(id, "/items/dark_lowbat")] }] });
    // Another operation's record, in the same organization, and one that does not exist.
    expectCitation((await resultOf(managerA.client, op.id, withCite(other.e))).error, "citation_evidence");
    expectCitation((await resultOf(managerA.client, op.id, withCite(randomUUID()))).error, "citation_evidence");
    // The operation's own id is not a record of it.
    expectCitation((await resultOf(managerA.client, op.id, withCite(op.id))).error, "citation_evidence");
    expectStillRunning(op);
    expect((await resultOf(managerA.client, op.id, withCite(e))).error).toBeNull();
  });

  it("another organization's evidence is refused as an unknown id, naming nothing about it", async () => {
    const { op, e } = await opWithEvidence();
    const foreign = await createOp(managerB, { microgridId: F.mgB });
    const foreignEvidence = await (async () => {
      const { data, error } = await captureOf(managerB.client, foreign, "read", exampleSnapshot());
      if (error || !data) throw new Error(`capture failed: ${error?.message}`);
      return (data as { evidence_id: string }).evidence_id;
    })();
    const result = { ...answeredResult(e), findings: [{ cat: "dark_low_battery", cites: [cite(foreignEvidence, "/items/dark_lowbat")] }] };
    const answer = await resultOf(managerA.client, op.id, result);
    const unknown = await resultOf(managerA.client, op.id, { ...result, findings: [{ cat: "dark_low_battery", cites: [cite(randomUUID(), "/items/dark_lowbat")] }] });
    expectCitation(answer.error, "citation_evidence");
    expect(answer.error).toEqual(unknown.error);
    expectStillRunning(op);
  });

  it("a pointer resolves when every token names a key or an index, and a JSON null resolves", async () => {
    const { op, e } = await opWithEvidence();
    const result = {
      schema: "site-day-result/1",
      outcome: "answered",
      escalateTo: null,
      findings: [
        {
          cat: "no_data",
          cites: [
            cite(e, "/items/no_data"),
            cite(e, "/items/no_data/ranges/0"),
            cite(e, "/items/no_data/ranges/0/1"),
            cite(e, "/items/no_data/ruledOut/0/grid/ptr"),
            cite(e, "/items/series/gridV/0"),
            cite(e, "/items/series/gridV/287"),
            cite(e, "/items/carry_in/soc/1"),
            cite(e, `/items/meter_readings/${D3}/end`),
            cite(e, "/items/series/pvW"),
          ],
        },
      ],
      hypotheses: [],
      unavailable: [],
    };
    const snapshot = exampleSnapshot();
    expect(snapshot.items.meter_readings[D3].end).toBeNull();
    expect(snapshot.items.series.gridV).toHaveLength(288);
    const { error } = await resultOf(managerA.client, op.id, result);
    expect(error?.message).toBeUndefined();
    expect(operationRow(op.id)?.status).toBe("completed");
  });

  it("a pointer that does not resolve is refused, each way it can miss", async () => {
    const { op, e } = await opWithEvidence();
    const miss = (pointer: string) => ({ ...answeredResult(e), findings: [{ cat: "dark_low_battery", cites: [cite(e, pointer)] }] });
    const pointers = [
      "/items/nope",
      "/items/dark_lowbat/nope",
      "/items/series/gridV/288",
      "/items/series/gridV/9999",
      "/items/series/gridV/-1",
      "/items/series/gridV/07",
      "/items/series/gridV/0x1",
      "/items/series/gridV/a",
      "/items/series/gridV/0/deeper",
      "/items/dark_lowbat/ranges/1",
      "/items/no_data/ruledOut/0/nope",
      "/items/meter_readings/00000000-0000-4000-8000-0000000000ff",
      // An object key is exact, whatever its case.
      "/items/Dark_lowbat",
      // A value that is null has nothing below it.
      `/items/meter_readings/${D3}/end/0`,
    ];
    for (const pointer of pointers) {
      expectCitation((await resultOf(managerA.client, op.id, miss(pointer))).error, "citation_pointer");
    }
    // Nothing outside the items resolves: the grammar refuses it first.
    expectShape((await resultOf(managerA.client, op.id, miss("/window/date"))).error, "finding_cites");
    expectStillRunning(op);
  });

  it("a pointer resolves in the record it names, not in another record of the operation", async () => {
    const op = await createOp();
    const refusal = await captureOrThrow(op, "refused", refusedSnapshot(503, "METERING_UNAVAILABLE"));
    const read = await captureOrThrow(op, "read", exampleSnapshot());
    const result = (id: string, pointer: string) => ({
      schema: "site-day-result/1",
      outcome: "evidence_limited",
      escalateTo: null,
      findings: [{ cat: "refusal", cites: [cite(id, pointer)] }],
      hypotheses: [],
      unavailable: [{ cites: [cite(id, pointer)] }],
    });
    // `read` is the refusal's item; the read has none.
    expectCitation((await resultOf(managerA.client, op.id, result(read, "/items/read"))).error, "citation_pointer");
    expectCitation((await resultOf(managerA.client, op.id, result(refusal, "/items/series"))).error, "citation_pointer");
    expect((await resultOf(managerA.client, op.id, result(refusal, "/items/read"))).error).toBeNull();
  });

  it("every citation of a result is checked, not only the first of each list", async () => {
    const { op, e } = await opWithEvidence();
    const result = exampleResult(e);
    result.hypotheses[2].against = [cite(e, "/items/dark_lowbat"), cite(e, "/items/nope")];
    result.outcome = "escalation";
    expectCitation((await resultOf(managerA.client, op.id, result)).error, "citation_pointer");
    const late = exampleResult(e);
    late.unavailable.push({ cites: [cite(randomUUID(), "/items/m_unreadable")] });
    expectCitation((await resultOf(managerA.client, op.id, late)).error, "citation_evidence");
    expectStillRunning(op);
  });

  // ── Order of the checks ────────────────────────────────────────────────

  it("judges the gate, the shape, the outcome, the caps, the size, the citations and the budget in that order", async () => {
    const ballast = await createOp();
    const { op, e } = await opWithEvidence();
    const pointer = (n: number) => cite(e, `/items/series/gridV/${n}`);
    const many = (n: number) => Array.from({ length: n }, (_, i) => pointer(i % 288));
    try {
      setBallast(ballast, 100, 1);
      // Over the budget, and every earlier check passes: the budget answers last.
      expectRefusal((await resultOf(managerA.client, op.id, answeredResult(e))).error, "53400", "evidence_budget_full");
      // An unresolvable citation is judged before the budget.
      const missing = { ...answeredResult(e), findings: [{ cat: "dark_low_battery", cites: [cite(e, "/items/nope")] }] };
      expectCitation((await resultOf(managerA.client, op.id, missing)).error, "citation_pointer");
      // The size is judged before the citations: a result over 16 KiB of unresolvable pointers.
      expectTooLarge((await resultOf(managerA.client, op.id, sizedResult(e, MAX_RESULT + 1))).error);
      // The caps are judged before the size and the citations.
      const crowded = { ...answeredResult(e), findings: [{ cat: "dark_low_battery", cites: [...many(20), cite(e, "/items/nope")] }] };
      expectTooLarge((await resultOf(managerA.client, op.id, crowded)).error);
      // The outcome rule is judged before the caps.
      expectShape((await resultOf(managerA.client, op.id, { ...crowded, outcome: "evidence_limited" })).error, "outcome_limited");
      // The shape is judged before the outcome rule, and the gate before the shape.
      expectShape((await resultOf(managerA.client, op.id, { ...crowded, outcome: "other" })).error, "outcome");
      expectTooLarge((await resultOf(managerA.client, op.id, { ...answeredResult(e), pad: new Array(12_000).fill(0) })).error);
      expectStillRunning(op);
    } finally {
      clearBallast();
    }
  });

  // ── The caps (§ 5) ─────────────────────────────────────────────────────

  const gridPointers = (e: string, from: number, count: number) =>
    Array.from({ length: count }, (_, i) => cite(e, `/items/series/gridV/${from + i}`));

  it("a finding's list holds 20 citations, and 21 is too large", async () => {
    const { op, e } = await opWithEvidence();
    const withList = (n: number) => ({ ...answeredResult(e), findings: [{ cat: "dark_low_battery", cites: gridPointers(e, 0, n) }] });
    expectTooLarge((await resultOf(managerA.client, op.id, withList(21))).error);
    expectStillRunning(op);
    const { data, error } = await resultOf(managerA.client, op.id, withList(20));
    expect(error).toBeNull();
    expect(data).toMatchObject({ status: "completed" });
  });

  it("a hypothesis's supports and against, and an unavailable entry, hold 20 and refuse 21", async () => {
    const lists: [string, (r: any, cites: string[]) => void][] = [
      ["supports", (r, cites) => (r.hypotheses[0].supports = cites)],
      ["against", (r, cites) => (r.hypotheses[0].against = cites)],
      ["an unavailable entry", (r, cites) => (r.unavailable = [{ cites }])],
    ];
    for (const [name, apply] of lists) {
      const { op, e } = await opWithEvidence();
      const build = (n: number) => {
        const r: any = {
          schema: "site-day-result/1",
          outcome: "evidence_limited",
          escalateTo: null,
          findings: [{ cat: "no_data", cites: [cite(e, "/items/no_data")] }],
          hypotheses: [{ code: "gateway_or_link_down", finding: 0, supports: [cite(e, "/items/no_data/ruledOut/0")], against: [], confirmBy: "provider_history" }],
          unavailable: [{ cites: [cite(e, "/items/m_unreadable")] }],
        };
        apply(r, gridPointers(e, 0, n));
        return r;
      };
      expectTooLarge((await resultOf(managerA.client, op.id, build(21))).error);
      expectStillRunning(op);
      expect((await resultOf(managerA.client, op.id, build(20))).error, name).toBeNull();
    }
  });

  it("a result holds 120 citations in all, and 121 is too large", async () => {
    const { op, e } = await opWithEvidence();
    // Three findings of 20, and unavailable entries making up the rest.
    const build = (entries: number[]) => ({
      schema: "site-day-result/1",
      outcome: "evidence_limited",
      escalateTo: null,
      findings: [
        { cat: "dark_known_cut", cites: gridPointers(e, 0, 20) },
        { cat: "dark_low_battery", cites: gridPointers(e, 20, 20) },
        { cat: "no_data", cites: gridPointers(e, 40, 20) },
      ],
      hypotheses: [],
      unavailable: entries.map((n, i) => ({ cites: gridPointers(e, 60 + i * 20, n) })),
    });
    expectTooLarge((await resultOf(managerA.client, op.id, build([20, 20, 20, 1]))).error);
    expectTooLarge((await resultOf(managerA.client, op.id, build([20, 20, 21]))).error);
    expectStillRunning(op);
    const { data, error } = await resultOf(managerA.client, op.id, build([20, 20, 20]));
    expect(error).toBeNull();
    expect(data).toMatchObject({ status: "completed" });
    expect((data as Operation).result_size).toBeLessThan(MAX_RESULT);
  });

  it("a citation listed twice is counted twice, and refused by no other rule", async () => {
    const { op, e } = await opWithEvidence();
    const twice = { ...answeredResult(e), findings: [{ cat: "dark_low_battery", cites: [cite(e, "/items/dark_lowbat"), cite(e, "/items/dark_lowbat")] }] };
    expect((await resultOf(managerA.client, op.id, twice)).error).toBeNull();
    const { op: crowded, e: ce } = await opWithEvidence();
    const same = cite(ce, "/items/dark_lowbat");
    const twentyOne = { ...answeredResult(ce), findings: [{ cat: "dark_low_battery", cites: new Array(21).fill(same) }] };
    expectTooLarge((await resultOf(managerA.client, crowded.id, twentyOne)).error);
  });

  // ── The size (§ 5, § 8) ────────────────────────────────────────────────

  it("a result of 16 KiB is not too large, and one byte more is", async () => {
    const { op, e } = await opWithEvidence();
    const atBound = sizedResult(e, MAX_RESULT);
    const over = sizedResult(e, MAX_RESULT + 1);
    expect(jsonbSize(atBound)).toBe(MAX_RESULT);
    expect(jsonbSize(over)).toBe(MAX_RESULT + 1);
    // Its pointers name nothing, so a size that passes is refused by them.
    expectCitation((await resultOf(managerA.client, op.id, atBound)).error, "citation_pointer");
    expectTooLarge((await resultOf(managerA.client, op.id, over)).error);
    // The stored text is the count, whatever the caller's formatting.
    const text = JSON.stringify(atBound);
    expect(text.length).toBeLessThan(MAX_RESULT);
    expectStillRunning(op);
  });

  it("a result is counted from its stored text, whatever the document's own whitespace", async () => {
    const { op, e } = await opWithEvidence();
    const result = exampleResult(e);
    const pretty = JSON.stringify(result, null, 6);
    const response = await postRaw(managerA, op, pretty);
    expect(response.status).toBe(200);
    expect((response.body as unknown as Operation).result_size).toBe(jsonbSize(result));
  });

  // ── Hostile JSON ───────────────────────────────────────────────────────

  it("refuses numbers written to print as gigabytes, before anything is printed, and the database keeps answering", async () => {
    const { op, e } = await opWithEvidence();
    const bomb = "1e131000";
    const result = answeredResult(e);

    const padded = { ...result, pad: new Array(6000).fill("BOMB") };
    const first = await postRaw(managerA, op, JSON.stringify(padded).replaceAll('"BOMB"', bomb));
    expect(first.status).toBe(400);
    expect(first.body).toMatchObject({ code: "22023", details: "result_shape_invalid", message: "result_shape_invalid: number_range" });

    // As the places a number may go in a result, and as a negative and a tiny one.
    const places: [string, any][] = [
      ["escalateTo", { ...result, escalateTo: "BOMB" }],
      ["outcome", { ...result, outcome: "BOMB" }],
      ["a citation", { ...result, findings: [{ cat: "dark_low_battery", cites: ["BOMB"] }] }],
      ["a category", { ...result, findings: [{ cat: "BOMB", cites: [cite(e, "/items/dark_lowbat")] }] }],
      ["an unavailable entry", { ...result, unavailable: [{ cites: ["BOMB"] }] }],
      ["a key's value", { ...result, schema: "BOMB" }],
    ];
    for (const [name, doc] of places) {
      const res = await postRaw(managerA, op, JSON.stringify(doc).replaceAll('"BOMB"', bomb));
      expect(res.body.message, name).toBe("result_shape_invalid: number_range");
    }
    for (const literal of ["-1e131000", "1e-9000", "9e131000"]) {
      const res = await postRaw(managerA, op, JSON.stringify({ ...result, pad: ["BOMB"] }).replaceAll('"BOMB"', literal));
      expect(res.body.message, literal).toBe("result_shape_invalid: number_range");
    }
    expectStillRunning(op);
    // The backend is up and the operation takes a real result.
    expect((await resultOf(managerA.client, op.id, result)).error).toBeNull();
  });

  // A numeric keeps the scale it was written with, zero included, so
  // `0e-16383` is eight characters of JSON that print as 16,385 and sit inside
  // the range of a finding's index. Six thousand of them stay under the gate
  // and, unrefused, print about a hundred megabytes; they are refused by
  // scale, which is read without printing.
  it("refuses a zero or a short number written with a huge scale, before anything is printed", async () => {
    const { op, e } = await opWithEvidence();
    const result = answeredResult(e);
    const cases: [string, string][] = [
      ["a zero with a large negative exponent", "0e-1000"],
      ["a zero with the largest negative exponent", "0e-16383"],
      ["a negative zero with the largest negative exponent", "-0e-16383"],
      ["a zero written out with sixty zeros", `0.${"0".repeat(60)}`],
      ["a one written with sixty trailing zeros", `1.${"0".repeat(60)}`],
      ["a one with one trailing zero", "1.0"],
    ];
    for (const [name, literal] of cases) {
      const pad = await postRaw(managerA, op, JSON.stringify({ ...result, pad: new Array(6000).fill("BOMB") }).replaceAll('"BOMB"', literal));
      expect(pad.body, name).toMatchObject({ details: "result_shape_invalid", message: "result_shape_invalid: number_range" });
    }
    // As a hypothesis's finding index, which is the one number a result holds, and where a text would be read.
    const hypothesis = exampleResult(e);
    for (const literal of ["0e-16383", "-0e-16383", "0.0"]) {
      hypothesis.hypotheses[0].finding = "BOMB";
      const res = await postRaw(managerA, op, JSON.stringify(hypothesis).replaceAll('"BOMB"', literal));
      expect(res.body.message, literal).toBe("result_shape_invalid: number_range");
      const asCite = { ...result, findings: [{ cat: "dark_low_battery", cites: ["BOMB"] }] };
      expect((await postRaw(managerA, op, JSON.stringify(asCite).replaceAll('"BOMB"', literal))).body.message, literal).toBe(
        "result_shape_invalid: number_range",
      );
    }
    // An index written as an integer is stored, in a form with no scale.
    expectStillRunning(op);
    const stored = exampleResult(e);
    stored.hypotheses[0].finding = "INDEX";
    const ok = await postRaw(managerA, op, JSON.stringify(stored).replaceAll('"INDEX"', "2"));
    expect(ok.status).toBe(200);
  });

  // The gate is on the argument's binary size, 128 KiB; an array of zeros is
  // twelve bytes each in it and two in the text.
  it("a document over the gate is too large without being read, and one under it is read", async () => {
    const { op, e } = await opWithEvidence();
    const padded = (n: number) => ({ ...answeredResult(e), junk: new Array(n).fill(0) });
    // Under the gate: read, and refused by the shape check, which names the key.
    expectShape((await resultOf(managerA.client, op.id, padded(5_000))).error, "top_keys");
    // Over it: too large, without the shape check, which would have named the key.
    expectTooLarge((await resultOf(managerA.client, op.id, padded(12_000))).error);
    expectStillRunning(op);
  });

  it("holds a result's nesting to four levels, and a document nested far deeper is refused without the database failing", async () => {
    const { op, e } = await opWithEvidence();
    const deep = "[".repeat(2000) + "]".repeat(2000);
    const response = await postRaw(managerA, op, `{"schema":"site-day-result/1","outcome":"answered","escalateTo":null,"findings":${deep},"hypotheses":[],"unavailable":[]}`);
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ details: "result_shape_invalid", message: "result_shape_invalid: depth" });
    expectStillRunning(op);
    expect((await resultOf(managerA.client, op.id, answeredResult(e))).error).toBeNull();
  });

  // ── The budget (§ 8) ───────────────────────────────────────────────────

  it("completes an operation whose result brings the counted bytes to exactly 40 MiB, and refuses one byte more, leaving it running", async () => {
    const ballast = await createOp();
    const { op, e } = await opWithEvidence();
    const result = exampleResult(e);
    const size = jsonbSize(result);
    try {
      setBallast(ballast, size, 1);
      const refused = await resultOf(managerA.client, op.id, result);
      expectRefusal(refused.error, "53400", "evidence_budget_full");
      expectStillRunning(op);
      // The evidence it rests on is kept, and the same result is accepted when the byte is there.
      expect(evidenceCount([op.id])).toBe(1);
      setBallast(ballast, size, 0);
      const fits = await resultOf(managerA.client, op.id, result);
      expect(fits.error).toBeNull();
      const total = ownerRows<{ n: number }>(
        `SELECT (SELECT coalesce(sum(size), 0) FROM public.operation_evidence)
              + (SELECT coalesce(sum(result_size), 0) FROM public.operations) AS n`,
      )[0].n;
      expect(Number(total)).toBe(BUDGET);
    } finally {
      clearBallast();
    }
  });

  it("counts the result sizes of other operations against the budget, and the evidence it holds itself", async () => {
    const ballast = await createOp();
    const done = await opWithEvidence();
    expect((await resultOf(managerA.client, done.op.id, exampleResult(done.e))).error).toBeNull();
    const { op, e } = await opWithEvidence();
    const result = answeredResult(e);
    const size = jsonbSize(result);
    try {
      // Room when the result sizes are left out of the sum, not when they are in it.
      setBallast(ballast, size, 0, false);
      expectRefusal((await resultOf(managerA.client, op.id, result)).error, "53400", "evidence_budget_full");
      expectStillRunning(op);
      setBallast(ballast, size, 0, true);
      expect((await resultOf(managerA.client, op.id, result)).error).toBeNull();
    } finally {
      clearBallast();
    }
  });

  it("a result waits for the budget lock held by another transaction, and then completes", async () => {
    const { op, e } = await opWithEvidence();
    const holder = await holdAdvisoryLock(BUDGET_LOCK_KEY, 8);
    // A request builder runs when awaited; Promise.resolve awaits it now.
    const result = Promise.resolve(resultOf(managerA.client, op.id, answeredResult(e)));
    // Not the clock: the result is in the lock's queue, an advisory request
    // that is not granted, while the holder still has it. A result that did
    // not take the lock would never appear there.
    await waitForQueuedOn(BUDGET_LOCK_KEY);
    const answer = await result;
    await holder.done;
    expect(answer.error).toBeNull();
    expect(answer.data).toMatchObject({ status: "completed" });
  });

  it("a result that waits for a concurrent cancel re-reads the row and is refused (E3)", async () => {
    const { op, e } = await opWithEvidence();
    const { holder, contender } = await raceAgainstHeldTransaction(
      `  PERFORM 1 FROM public.operations WHERE id = '${op.id}' FOR UPDATE;
  UPDATE public.operations SET status = 'cancelled', ended_at = now() WHERE id = '${op.id}';`,
      () => resultOf(managerA.client, op.id, answeredResult(e)),
    );
    expect(holder.ok, holder.output).toBe(true);
    expectRefusal(contender.error, "55000", "operation_not_running");
    expect(operationRow(op.id)).toMatchObject({ status: "cancelled", result: null });
  });

  // The lock order of 20261126200000 item 9: the operation's row first, the
  // budget lock second. The holder is a capture's order, the row and then the
  // budget lock; a result that took the budget lock before its row would hold
  // what the holder wants while it waits for what the holder has, and the
  // database would end one of them as a deadlock.
  it("takes the operation's row before the budget lock, as a capture does, so the two cannot deadlock", async () => {
    const { op, e } = await opWithEvidence();
    const { holder, contender } = await raceAgainstHeldTransaction(
      `  PERFORM 1 FROM public.operations WHERE id = '${op.id}' FOR UPDATE;
  PERFORM pg_advisory_xact_lock(${BUDGET_LOCK_KEY});`,
      () => resultOf(managerA.client, op.id, answeredResult(e)),
    );
    expect(holder.ok, holder.output).toBe(true);
    expect(contender.error).toBeNull();
    expect(contender.data).toMatchObject({ status: "completed" });
  });

  it("two results for one operation complete it once", async () => {
    const { op, e } = await opWithEvidence();
    const results = await Promise.all([
      resultOf(managerA.client, op.id, answeredResult(e)),
      resultOf(managerA.client, op.id, answeredResult(e)),
    ]);
    expect(results.filter((r) => r.error === null)).toHaveLength(1);
    const refused = results.find((r) => r.error !== null)!;
    expectRefusal(refused.error, "55000", "operation_not_running");
    expect(operationRow(op.id)?.status).toBe("completed");
  });

  it("carries a lock timeout of 15 seconds, as capture does", () => {
    for (const name of ["fn_operation_result", "fn_operation_capture"]) {
      const rows = ownerRows<{ proconfig: string[] }>(
        `SELECT proconfig FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '${name}'`,
      );
      expect(rows[0].proconfig, name).toEqual(expect.arrayContaining(["lock_timeout=15s"]));
    }
  });

  it("a capture and a result for the last room complete one and refuse the other", async () => {
    const ballast = await createOp();
    const { op: resultOp, e } = await opWithEvidence();
    const capturing = await createOp();
    const refusal = refusedSnapshot(503, "METERING_UNAVAILABLE");
    const result = answeredResult(e);
    // Room for the larger of the two, so either fits alone and not both.
    const room = Math.max(jsonbSize(refusal), jsonbSize(result));
    try {
      setBallast(ballast, room, 0);
      const [stored, completed] = await Promise.all([
        captureOf(managerA.client, capturing, "refused", refusal),
        resultOf(managerA.client, resultOp.id, result),
      ]);
      const captureStored = (stored.data as { disposition: string } | null)?.disposition === "stored";
      const resultStored = completed.error === null;
      expect([captureStored, resultStored].filter(Boolean)).toHaveLength(1);
      if (!resultStored) {
        expectRefusal(completed.error, "53400", "evidence_budget_full");
        expectStillRunning(resultOp);
      } else {
        expect((stored.data as { failure_code: string }).failure_code).toBe("evidence_budget_full");
      }
      const total = ownerRows<{ n: number }>(
        `SELECT (SELECT coalesce(sum(size), 0) FROM public.operation_evidence)
              + (SELECT coalesce(sum(result_size), 0) FROM public.operations) AS n`,
      )[0].n;
      expect(Number(total)).toBeLessThanOrEqual(BUDGET);
    } finally {
      clearBallast();
    }
  });

  // ── The retention pass (§ 8) ───────────────────────────────────────────

  it("deletes an ended operation 90 days after it ended, with all its evidence, and keeps a younger one", async () => {
    const old = {
      microgridId: F.mgSeedA,
      orgId: F.orgA,
      count: 1,
      daysAgo: 91,
      evidence: 3,
    };
    const completed = seedOperations({ ...old, status: "completed" });
    const failed = seedOperations({ ...old, status: "failed", failureCode: "no_successful_read" });
    const cancelled = seedOperations({ ...old, status: "cancelled" });
    const failedAccess = seedOperations({ ...old, status: "failed", failureCode: "access_refused" });
    const expired = seedOperations({ ...old, status: "failed", failureCode: "expired" });
    // 89 days and 23 hours, 89 days, and 1 day: younger than the period.
    const young = [
      ...seedOperations({ ...old, daysAgo: 90, extraMinutes: -60, status: "completed" }),
      ...seedOperations({ ...old, daysAgo: 89, status: "failed", failureCode: "evidence_too_large" }),
      ...seedOperations({ ...old, daysAgo: 1, status: "cancelled" }),
    ];
    const gone = [...completed, ...failed, ...cancelled, ...failedAccess, ...expired];
    expect(evidenceCount(gone)).toBe(15);

    await createOp();

    expect(survivors(gone)).toEqual([]);
    expect(evidenceCount(gone)).toBe(0);
    expect(survivors(young)).toHaveLength(3);
    expect(evidenceCount(young)).toBe(9);
  });

  it("ends a running operation 90 days after it was created as failed and expired, with no actor, and does not delete it", async () => {
    const stale = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 1, daysAgo: 91, status: "running", evidence: 2 });
    const young = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 1, daysAgo: 89, status: "running", evidence: 1 });

    const created = await createOp();

    const [ended] = survivors(stale);
    expect(ended).toMatchObject({ status: "failed", failure_code: "expired", ended_by: null });
    expect(ended.ended_at).not.toBeNull();
    // Ended now, so 90 days from now it may be deleted, not before.
    expect(Math.abs(Date.now() - new Date(ended.ended_at!).getTime())).toBeLessThan(120_000);
    expect(evidenceCount(stale)).toBe(2);
    expect(survivors(young)).toEqual([expect.objectContaining({ status: "running", failure_code: null, ended_at: null })]);
    // The creation itself is the caller's.
    expect(created).toMatchObject({ status: "running", created_by: managerA.userId });
  });

  it("an expired operation is deleted by a pass 90 days after it was ended, with its evidence", async () => {
    const stale = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 1, daysAgo: 100, status: "running", evidence: 2 });
    await createOp();
    expect(survivors(stale)).toHaveLength(1);
    // Ninety-one days later, as the clock would have it.
    ownerRun(
      `DO $age$ BEGIN
         ALTER TABLE public.operations DISABLE TRIGGER trg_operations_guard_update;
         UPDATE public.operations SET created_at = created_at - interval '95 days', ended_at = now() - interval '91 days'
          WHERE id IN (${idList(stale)});
         ALTER TABLE public.operations ENABLE TRIGGER trg_operations_guard_update;
       END $age$`,
    );
    await createOp();
    expect(survivors(stale)).toEqual([]);
    expect(evidenceCount(stale)).toBe(0);
  });

  it("never deletes a running operation, however old", async () => {
    const ancient = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 2000, status: "running", evidence: 1 });
    await createOp();
    const rows = survivors(ancient);
    expect(rows).toHaveLength(3);
    // Ended as expired by this pass, and kept by it: ended_at is now.
    for (const row of rows) expect(row).toMatchObject({ status: "failed", failure_code: "expired", ended_by: null });
    expect(evidenceCount(ancient)).toBe(3);
  });

  it("ends at most 50 expired operations a pass, the oldest created first, and the rest on the next", async () => {
    const stale = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 60, daysAgo: 91, status: "running" });
    await createOp();
    let rows = survivors(stale);
    const ended = rows.filter((r) => r.status === "failed");
    expect(ended).toHaveLength(50);
    expect(rows.filter((r) => r.status === "running")).toHaveLength(10);
    // `stale` is oldest first: the ten that remain are the youngest.
    const endedIds = new Set(ended.map((r) => r.id));
    expect(stale.slice(0, 50).every((id) => endedIds.has(id))).toBe(true);
    await createOp();
    rows = survivors(stale);
    expect(rows.filter((r) => r.status === "failed")).toHaveLength(60);
  });

  it("deletes at most 50 ended operations a pass, the oldest ended first, and the rest on the next", async () => {
    const old = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 60, daysAgo: 120, status: "completed", evidence: 1 });
    await createOp();
    let rows = survivors(old);
    expect(rows).toHaveLength(10);
    // The ten that remain are the youngest.
    expect(rows.map((r) => r.id).sort()).toEqual(old.slice(50).sort());
    expect(evidenceCount(old)).toBe(10);
    await createOp();
    rows = survivors(old);
    expect(rows).toEqual([]);
    expect(evidenceCount(old)).toBe(0);
  });

  it("deletes at most 200 rows a pass, an operation and its evidence together, stopping at the first that would pass it", async () => {
    // Six rows each: 33 operations are 198 rows, the 34th would make 204.
    const old = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 40, daysAgo: 120, status: "failed", failureCode: "no_successful_read", evidence: 5 });
    await createOp();
    const rows = survivors(old);
    expect(rows).toHaveLength(7);
    expect(rows.map((r) => r.id).sort()).toEqual(old.slice(33).sort());
    // No half-deleted operation: the ones that stay hold all their evidence.
    expect(evidenceCount(old)).toBe(7 * 5);
    await createOp();
    expect(survivors(old)).toEqual([]);
    expect(evidenceCount(old)).toBe(0);
  });

  it("the row bound is 200 and not 201: a total that lands on 201 stops the pass before that operation", async () => {
    // 33 operations of six rows are 198; the next holds three rows, which would make 201.
    const first = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 33, daysAgo: 120, status: "failed", failureCode: "no_successful_read", evidence: 5 });
    const [last] = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 1, daysAgo: 119, status: "failed", failureCode: "no_successful_read", evidence: 2 });
    await createOp();
    expect(survivors(first)).toEqual([]);
    expect(survivors([last])).toHaveLength(1);
    expect(evidenceCount([last])).toBe(2);
    // One row fewer fits: the same shape with a two-row last operation makes exactly 200.
    await createOp();
    expect(survivors([last])).toEqual([]);
    const exact = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 33, daysAgo: 120, status: "failed", failureCode: "no_successful_read", evidence: 5 });
    const [fits] = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 1, daysAgo: 119, status: "failed", failureCode: "no_successful_read", evidence: 1 });
    const [after] = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 1, daysAgo: 118, status: "failed", failureCode: "no_successful_read", evidence: 0 });
    await createOp();
    expect(survivors(exact)).toEqual([]);
    expect(survivors([fits])).toEqual([]);
    // 198 + 2 = 200 is allowed, and the pass stops there: the next would be 201.
    expect(survivors([after])).toHaveLength(1);
  });

  it("the row bound counts an operation's evidence, so fewer than 50 are deleted when each holds more than three", async () => {
    // Four evidence rows each is five rows: 40 operations are exactly 200 rows.
    const old = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 45, daysAgo: 120, status: "cancelled", evidence: 4 });
    await createOp();
    expect(survivors(old)).toHaveLength(5);
    expect(evidenceCount(old)).toBe(5 * 4);
  });

  it("deletes an expired and an ended batch in one pass, the expiry first and not counted against the rows", async () => {
    const stale = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 50, daysAgo: 91, status: "running", evidence: 1 });
    const old = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 50, daysAgo: 120, status: "failed", failureCode: "expired", evidence: 3 });
    await createOp();
    expect(survivors(old)).toEqual([]);
    expect(survivors(stale).filter((r) => r.failure_code === "expired")).toHaveLength(50);
    // The newly ended are not deleted by the pass that ended them.
    expect(evidenceCount(stale)).toBe(50);
    expect(evidenceCount(old)).toBe(0);
  });

  it("runs across organizations, and tells the caller nothing about what it changed", async () => {
    const otherOrg = seedOperations({ microgridId: F.mgB, orgId: F.orgB, count: 5, daysAgo: 120, status: "completed", evidence: 1 });
    const otherStale = seedOperations({ microgridId: F.mgB, orgId: F.orgB, count: 5, daysAgo: 100, status: "running" });
    // The caller reads none of them, before or after.
    const before = await managerA.client.from("operations").select("id").in("id", [...otherOrg, ...otherStale]);
    expect(before.data).toEqual([]);

    const { data, error } = await createRaw(managerA.client);
    expect(error).toBeNull();

    // Another organization's operations were ended and deleted by this caller's create.
    expect(survivors(otherOrg)).toEqual([]);
    expect(survivors(otherStale)).toHaveLength(5);
    expect(survivors(otherStale).every((r) => r.failure_code === "expired" && r.ended_by === null)).toBe(true);
    // The answer is the new operation alone: its columns, nothing of the pass.
    expect(Object.keys(data as object).sort()).toEqual([...OPERATION_COLUMNS].sort());
    expect(data).toMatchObject({ status: "running", created_by: managerA.userId, org_id: F.orgA });
    const after = await managerA.client.from("operations").select("id").in("id", [...otherOrg, ...otherStale]);
    expect(after.data).toEqual([]);
    createdSinceCleanup += 1;
  });

  it("a pass with nothing to do answers the same", async () => {
    const { data, error } = await createRaw(managerA.client);
    expect(error).toBeNull();
    expect(Object.keys(data as object).sort()).toEqual([...OPERATION_COLUMNS].sort());
    createdSinceCleanup += 1;
  });

  it("records no actor on anything it ends, and does not touch what it leaves", async () => {
    const stale = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 91, status: "running" });
    const recent = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 30, status: "completed", evidence: 1 });
    const before = ownerRows<Record<string, unknown>>(`SELECT * FROM public.operations WHERE id IN (${idList(recent)}) ORDER BY id`);
    await createOp();
    for (const row of survivors(stale)) expect(row.ended_by).toBeNull();
    expect(ownerRows(`SELECT * FROM public.operations WHERE id IN (${idList(recent)}) ORDER BY id`)).toEqual(before);
    expect(evidenceCount(recent)).toBe(3);
  });

  it("a create refused for access leaves what was eligible in place", async () => {
    const old = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 120, status: "completed", evidence: 1 });
    const stale = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 91, status: "running" });
    const untouched = () => {
      expect(survivors(old)).toHaveLength(3);
      expect(survivors(stale).every((r) => r.status === "running")).toBe(true);
    };
    // No access, an unknown microgrid, an account with no role, a tenant, and anon.
    expectRefusal((await createRaw(managerB.client)).error, "42501", "operations_forbidden");
    expectRefusal((await createRaw(noRole.client)).error, "42501", "operations_forbidden");
    expectRefusal((await createRaw(tenantUser.client)).error, "42501", "operations_forbidden");
    expectRefusal((await createRaw(managerA.client, { microgridId: randomUUID() })).error, "42501", "operations_forbidden");
    expectApiRoleRefused((await createRaw(anonClient())).error);
    untouched();
  });

  it("a create refused for the plugin, the day, the zone or the floor leaves what was eligible in place", async () => {
    const old = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 120, status: "completed", evidence: 1 });
    const stale = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 91, status: "running" });
    await setPlugin(F.orgA, false);
    try {
      expectRefusal((await createRaw(managerA.client)).error, "55000", "operations_disabled");
    } finally {
      await setPlugin(F.orgA, true);
    }
    expectRefusal((await createRaw(managerA.client, { date: "2999-01-01" })).error, "22023", "window_not_closed");
    expectRefusal((await createRaw(managerA.client, { tz: "Europe/London" })).error, "22023", "window_zone_stale");
    expectRefusal((await createRaw(managerA.client, { date: "1999-12-31" })).error, "22023", "window_too_early");
    expect(survivors(old)).toHaveLength(3);
    expect(survivors(stale).every((r) => r.status === "running")).toBe(true);
  });

  it("is not waited for a row another transaction holds: that operation is left for a later pass", async () => {
    const stale = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 2, daysAgo: 91, status: "running" });
    const old = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 2, daysAgo: 120, status: "cancelled", evidence: 1 });
    const held = [stale[0], old[0]];
    // The holder keeps both rows for ten seconds; the create must not wait for them.
    const marker = `held-${randomUUID()}`;
    const child = spawn("supabase", [
      "db",
      "query",
      "--agent=no",
      "-o",
      "json",
      `DO $hold$ BEGIN PERFORM 1 FROM public.operations WHERE id IN (${idList(held)}) FOR UPDATE; PERFORM pg_sleep(10); /* ${marker} */ END $hold$`,
    ]);
    const finished = new Promise<void>((resolve) => child.on("close", () => resolve()));
    const started = Date.now();
    for (;;) {
      const probe = ownerRows<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE query LIKE '%${marker}%' AND state = 'active' AND wait_event = 'PgSleep'`,
      );
      if (probe[0]?.n === 1) break;
      if (Date.now() - started > 20_000) throw new Error("the holder did not take its rows");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const began = Date.now();
    await createOp();
    const waited = Date.now() - began;
    await finished;

    expect(waited).toBeLessThan(7_000);
    // The rows it could take were taken; the two it could not are as they were.
    const [heldStale] = survivors([stale[0]]);
    expect(heldStale).toMatchObject({ status: "running" });
    expect(survivors([stale[1]])[0]).toMatchObject({ status: "failed", failure_code: "expired" });
    expect(survivors([old[0]])).toHaveLength(1);
    expect(survivors([old[1]])).toEqual([]);
    // And the next pass takes them.
    await createOp();
    expect(survivors([stale[0]])[0]).toMatchObject({ status: "failed", failure_code: "expired" });
    expect(survivors([old[0]])).toEqual([]);
  });

  // ── The floor on the window's date (create) ────────────────────────────

  it("refuses a day before 2000-01-01 as window_too_early, and accepts that day", async () => {
    for (const date of ["1999-12-31", "1970-01-01", "0001-01-01", "0001-12-31"]) {
      expectRefusal((await createRaw(managerA.client, { date })).error, "22023", "window_too_early");
    }
    const { data, error } = await createRaw(managerA.client, { date: "2000-01-01" });
    expect(error).toBeNull();
    expect(data).toMatchObject({ window_date: "2000-01-01", status: "running" });
    createdSinceCleanup += 1;
    // Nothing was stored for the refused ones.
    expect(ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.operations WHERE window_date < DATE '2000-01-01'`)[0].n).toBe(0);
  });

  it("the floor is not the microgrid's creation day: a day before the microgrid was entered is accepted", async () => {
    const created = ownerRows<{ day: string }>(`SELECT created_at::date::text AS day FROM public.microgrids WHERE id = '${F.mgA}'`)[0].day;
    expect(DATE < created).toBe(true);
    const op = await createOp();
    expect(op.window_date).toBe(DATE);
  });

  it("judges the floor after the day's closing and the zone, and only for a caller with access", async () => {
    // A zone that is stale is reported before the floor, a caller without access before both.
    expectRefusal((await createRaw(managerA.client, { date: "1999-01-01", tz: "Europe/London" })).error, "22023", "window_zone_stale");
    expectRefusal((await createRaw(managerB.client, { date: "1999-01-01" })).error, "42501", "operations_forbidden");
    await setPlugin(F.orgA, false);
    try {
      expectRefusal((await createRaw(managerA.client, { date: "1999-01-01" })).error, "55000", "operations_disabled");
    } finally {
      await setPlugin(F.orgA, true);
    }
  });

  it("a create keeps every check it had, in the order it had them", async () => {
    // A missing argument first, then access, the plugin, the zone, the day's closing.
    for (const who of [managerA, managerB, noRole]) {
      const { error } = await who.client.rpc("fn_operation_create", { _microgrid_id: null, _window_date: DATE, _window_tz: KAMPALA, _window_zone: "microgrid" } as any);
      expectRefusal(error, "22023", "operation_request_invalid");
    }
    expectRefusal((await createRaw(managerA.client, { date: "2999-01-01" })).error, "22023", "window_not_closed");
    expectRefusal((await createRaw(managerA.client, { date: "2999-01-01", zone: "fallback" })).error, "22023", "window_zone_stale");
    expectRefusal((await createRaw(managerA.client, { tz: "Not/AZone" })).error, "22023", "window_zone_stale");
    expectRefusal((await createRaw(await noSubjectClient())).error, "42501", "operations_unauthenticated");
    expectApiRoleRefused((await createRaw(anonClient())).error);
    expectApiRoleRefused((await createRaw(await serviceClient())).error);
  });

  // ── The bound on running operations (create) ───────────────────────────

  it("a microgrid holds ten running operations, and the eleventh is refused as operation_running_limit", async () => {
    const ops: Operation[] = [];
    for (let i = 0; i < 10; i++) ops.push(await createOp(managerA, { microgridId: F.mgLimit }));
    const eleventh = await createRaw(managerA.client, { microgridId: F.mgLimit });
    expectRefusal(eleventh.error, "55000", "operation_running_limit");
    expect(ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.operations WHERE microgrid_id = '${F.mgLimit}'`)[0].n).toBe(10);
    // The bound is the microgrid's, whoever asks: a super admin is refused too.
    expectRefusal((await createRaw(superAdmin.client, { microgridId: F.mgLimit })).error, "55000", "operation_running_limit");
    // Another microgrid of the same organization is not affected.
    expect((await createRaw(managerA.client, { microgridId: F.mgBeside })).error).toBeNull();
    // An operation that ends makes room: cancelled, failed, or completed, each.
    expect((await transition(managerA.client, ops[0].id, "cancelled")).error).toBeNull();
    expect((await createRaw(managerA.client, { microgridId: F.mgLimit })).error).toBeNull();
    expectRefusal((await createRaw(managerA.client, { microgridId: F.mgLimit })).error, "55000", "operation_running_limit");
    expect((await transition(managerA.client, ops[1].id, "failed", "access_refused")).error).toBeNull();
    expect((await createRaw(managerA.client, { microgridId: F.mgLimit })).error).toBeNull();
    const e = await captureOrThrow(ops[2], "read", exampleSnapshot());
    expect((await resultOf(managerA.client, ops[2].id, answeredResult(e))).error).toBeNull();
    expect((await createRaw(managerA.client, { microgridId: F.mgLimit })).error).toBeNull();
    expectRefusal((await createRaw(managerA.client, { microgridId: F.mgLimit })).error, "55000", "operation_running_limit");
    createdSinceCleanup += 5;
  });

  it("a refused create stores nothing and the operation it would have made does not exist", async () => {
    const ops: Operation[] = [];
    for (let i = 0; i < 10; i++) ops.push(await createOp(managerA, { microgridId: F.mgLimit }));
    const before = ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.operations WHERE org_id = '${F.orgA}'`)[0].n;
    expectRefusal((await createRaw(managerA.client, { microgridId: F.mgLimit })).error, "55000", "operation_running_limit");
    expect(ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.operations WHERE org_id = '${F.orgA}'`)[0].n).toBe(before);
    createdSinceCleanup += 5;
  });

  it("the ten count only operations younger than 90 days, so expired ones hold no place, even more than a pass reaches", async () => {
    // Ten created just under 90 days ago hold their places; the same ten just over do not.
    const young = seedOperations({ microgridId: F.mgLimit, orgId: F.orgA, count: 10, daysAgo: 90, extraMinutes: -30, status: "running" });
    expectRefusal((await createRaw(managerA.client, { microgridId: F.mgLimit })).error, "55000", "operation_running_limit");
    expect(survivors(young).every((r) => r.status === "running")).toBe(true);
    purgeOperations();
    const stale = seedOperations({ microgridId: F.mgLimit, orgId: F.orgA, count: 10, daysAgo: 90, extraMinutes: 30, status: "running" });
    expect((await createRaw(managerA.client, { microgridId: F.mgLimit })).error).toBeNull();
    expect(survivors(stale).every((r) => r.failure_code === "expired")).toBe(true);
    // 60 expired are more than one pass ends (50): the microgrid still takes a new operation.
    purgeOperations();
    const many = seedOperations({ microgridId: F.mgLimit, orgId: F.orgA, count: 60, daysAgo: 91, status: "running" });
    expect((await createRaw(managerA.client, { microgridId: F.mgLimit })).error).toBeNull();
    expect(survivors(many).filter((r) => r.status === "running")).toHaveLength(10);
    createdSinceCleanup += 2;
  });

  /**
   * Calls fn_operation_create as `userId` inside one transaction, expects the
   * refusal `code`, and fails when the refused call had assigned the
   * transaction an id: every write, a rolled-back one included, assigns one,
   * and a call that only reads and takes locks does not.
   */
  function refusalWritesNothing(userId: string, microgridId: string, code: string): void {
    expect(UUID_RE.test(userId) && UUID_RE.test(microgridId)).toBe(true);
    ownerRun(`DO $probe$
      BEGIN
        PERFORM set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true);
        PERFORM set_config('role', 'authenticated', true);
        BEGIN
          PERFORM public.fn_operation_create('${microgridId}', DATE '${DATE}', '${KAMPALA}', 'microgrid');
          RAISE EXCEPTION 'probe: the create was not refused';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM NOT LIKE '${code}%' THEN RAISE EXCEPTION 'probe: refused with %', SQLERRM; END IF;
        END;
        IF pg_current_xact_id_if_assigned() IS NOT NULL THEN
          RAISE EXCEPTION 'probe: the refused create wrote';
        END IF;
      END $probe$`);
  }

  it("a create refused at the running limit writes nothing, so a loop of them costs no pass and no dead rows", async () => {
    // Ten running operations that are young on this microgrid, and eligible rows elsewhere
    // that a pass would write to.
    const young = seedOperations({ microgridId: F.mgLimit, orgId: F.orgA, count: 10, daysAgo: 1, status: "running" });
    const old = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 120, status: "completed", evidence: 1 });
    const stale = seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 91, status: "running" });
    refusalWritesNothing(managerA.userId, F.mgLimit, "operation_running_limit");
    expectRefusal((await createRaw(managerA.client, { microgridId: F.mgLimit })).error, "55000", "operation_running_limit");
    expect(survivors(young).every((r) => r.status === "running")).toBe(true);
    expect(survivors(old)).toHaveLength(3);
    expect(survivors(stale).every((r) => r.status === "running")).toBe(true);
    // A create that is accepted runs the pass.
    expect((await createRaw(managerA.client, { microgridId: F.mgBeside })).error).toBeNull();
    createdSinceCleanup += 1;
    expect(survivors(old)).toEqual([]);
    expect(survivors(stale).every((r) => r.status === "failed")).toBe(true);
  });

  it("the refusals that come before the bound write nothing either", async () => {
    seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 120, status: "completed", evidence: 1 });
    seedOperations({ microgridId: F.mgSeedA, orgId: F.orgA, count: 3, daysAgo: 91, status: "running" });
    refusalWritesNothing(managerB.userId, F.mgA, "operations_forbidden");
    refusalWritesNothing(managerA.userId, "0c5f0000-0000-4000-8002-0000000000ff", "operations_forbidden");
  });

  it("the pass's two candidate queries use the partial indexes made for them", () => {
    const defs = ownerRows<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'operations' AND indexname IN ('operations_expiry_idx', 'operations_retention_idx') ORDER BY indexname`,
    );
    expect(defs).toHaveLength(2);
    expect(defs[0].indexdef).toContain("(created_at, id) WHERE (status = 'running'::operation_status)");
    expect(defs[1].indexdef).toContain("(ended_at, id) WHERE (status <> 'running'::operation_status)");
    // The planner may use each for the query shape the function runs and its order: with
    // sequential scans, bitmap scans and explicit sorts off, the plan names the index (the
    // tables here are too small for the planner to prefer one on cost).
    const planUses = (index: string, query: string) =>
      ownerRun(`DO $plan$
        DECLARE r text; plan text := '';
        BEGIN
          SET LOCAL enable_seqscan = off;
          SET LOCAL enable_bitmapscan = off;
          SET LOCAL enable_sort = off;
          FOR r IN EXECUTE '${query.replace(/'/g, "''")}' LOOP plan := plan || r || E'\\n'; END LOOP;
          IF plan NOT LIKE '%${index}%' THEN RAISE EXCEPTION 'plan does not use ${index}: %', plan; END IF;
        END $plan$`);
    planUses("operations_expiry_idx", `EXPLAIN SELECT o.id FROM operations o WHERE o.status = 'running' AND o.created_at <= now() - interval '90 days' ORDER BY o.created_at, o.id LIMIT 50 FOR UPDATE OF o SKIP LOCKED`);
    planUses("operations_retention_idx", `EXPLAIN SELECT o.id, o.ended_at FROM operations o WHERE o.status <> 'running' AND o.ended_at <= now() - interval '90 days' ORDER BY o.ended_at, o.id LIMIT 50 FOR UPDATE OF o SKIP LOCKED`);
  });

  // The count is under a lock on the microgrid, so two creates for the last
  // place cannot both pass. The holder takes the lock, adds the tenth
  // operation as the database owner and commits when its sleep ends; a create
  // that counted before taking the lock would see nine and succeed at once.
  it("counts under a lock on the microgrid: a create that waits for it sees what the holder added", async () => {
    for (let i = 0; i < 9; i++) await createOp(managerA, { microgridId: F.mgLimit });
    const holder = await holdAdvisoryLock(
      runningKey(F.mgLimit),
      6,
      `INSERT INTO public.operations (microgrid_id, org_id, window_date, window_tz, window_zone)
         VALUES ('${F.mgLimit}', '${F.orgA}', DATE '2026-09-01', 'Africa/Kampala', 'microgrid');`,
    );
    const create = Promise.resolve(createRaw(managerA.client, { microgridId: F.mgLimit }));
    await waitForQueuedOn(runningKey(F.mgLimit));
    const answer = await create;
    await holder.done;
    expectRefusal(answer.error, "55000", "operation_running_limit");
    expect(ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.operations WHERE microgrid_id = '${F.mgLimit}' AND status = 'running'`)[0].n).toBe(10);
    createdSinceCleanup += 5;
  });

  it("creates for other microgrids do not wait for that lock", async () => {
    const holder = await holdAdvisoryLock(runningKey(F.mgLimit), 6);
    const began = Date.now();
    const { error } = await createRaw(managerA.client, { microgridId: F.mgBeside });
    const waited = Date.now() - began;
    await holder.done;
    expect(error).toBeNull();
    expect(waited).toBeLessThan(5_000);
    createdSinceCleanup += 1;
  });

  it("two concurrent creates for the last place make one operation", async () => {
    for (let i = 0; i < 9; i++) await createOp(managerA, { microgridId: F.mgLimit });
    const results = await Promise.all([
      createRaw(managerA.client, { microgridId: F.mgLimit }),
      createRaw(managerA.client, { microgridId: F.mgLimit }),
    ]);
    expect(results.filter((r) => r.error === null)).toHaveLength(1);
    expectRefusal(results.find((r) => r.error !== null)!.error, "55000", "operation_running_limit");
    expect(ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.operations WHERE microgrid_id = '${F.mgLimit}'`)[0].n).toBe(10);
    createdSinceCleanup += 5;
  });

  // ── Cascade and the guards ─────────────────────────────────────────────

  it("deleting a microgrid still takes its operations and their results with it", async () => {
    const { op, e } = await opWithEvidence({ microgridId: F.mgBeside });
    expect((await resultOf(managerA.client, op.id, answeredResult(e))).error).toBeNull();
    const svc = await serviceClient();
    const { error } = await svc.from("microgrids").delete().eq("id", F.mgBeside);
    expect(error).toBeNull();
    expect(survivors([op.id])).toEqual([]);
    expect(evidenceCount([op.id])).toBe(0);
    await insertOrThrow(svc, "microgrids", {
      id: F.mgBeside,
      community_id: F.communityA,
      name: "OR MG Beside",
      currency: "UGX",
      timezone: KAMPALA,
    });
  });
});
