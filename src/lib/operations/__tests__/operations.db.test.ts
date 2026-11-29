/**
 * The operations capability against the database (#133 A2-11;
 * docs/investigation-evidence.md § 3, § 6, § 7, and the A2 exits): the real
 * composer with each person's own client, the real write functions, and a real
 * `captureSiteDay` over the synthetic provider (MGM_METERING_FIXTURES on), for
 * a microgrid whose edge carries a `SYNTHETIC-EDGE-` id and the case device
 * set of docs/investigation-cases.md § 1.
 *
 *   - the full path: create, capture, result, completed, read back;
 *   - the RESTART exit: state lives only in the database. A step is built,
 *     the runtime and every object are discarded, and a new composer from a
 *     fresh client carries the same operation on, across a refusal, a read, a
 *     result and the retry of an old attempt key;
 *   - the SECOND-TAB exit: two composers on one operation, at once and with
 *     the first tab's effect held in an open transaction, so each race meets
 *     the function's lock on purpose. Two captures with different keys, one
 *     key, a capture against a cancel, a result against a cancel, a result
 *     against a result, a cancel against a cancel: exactly one wins and the
 *     other gets the typed refusal, never a half-written state;
 *   - what the database refuses, in the shape supabase-js gives it, mapped
 *     by DETAIL: the budget (53400) and size (54000) refusals are typed, not
 *     faults;
 *   - the plugin gate, a tenant, another organization, a super admin acting
 *     for the wrong organization.
 *
 * Requires a running local Supabase (same harness as rls.test.ts);
 * `SKIP_RLS_TESTS=1` skips it.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  clientAs,
  createTestUser,
  LOCAL_SUPABASE_URL,
  mintServiceRoleJwt,
  raceAgainstHeldTransaction,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import { MeteringCapability } from "@/lib/metering/capability";
import { CASE_DEVICES } from "@/lib/metering/fixture/case-ids";
import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { dayKeyInZone } from "@/lib/timezone/day-key";
import { OPERATIONS_PLUGIN_NAME, OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { composeOperations } from "../compose";
import { fromDatabaseRefusal } from "../errors";
import { createSupabaseOperationsRepository } from "../infrastructure/supabase-repository";
import type { OperationsCapabilityContract, OperationsResult } from "../repository";
import type { CaptureOutcome, Investigation } from "../types";

const ORG_A = "0c5a0000-0000-4000-8000-00000000000a";
const ORG_B = "0c5a0000-0000-4000-8000-00000000000b";
const COMMUNITY_A = "0c5a0000-0000-4000-8001-00000000000a";
const COMMUNITY_B = "0c5a0000-0000-4000-8001-00000000000b";
const MG = "0c5a0000-0000-4000-8002-000000000001";
/** Where the running bound is reached, so no other test's creations count. */
const MG_LIMIT = "0c5a0000-0000-4000-8002-000000000002";
/** Whose stored zone a test changes. */
const MG_ZONE = "0c5a0000-0000-4000-8002-000000000003";
const MG_B = "0c5a0000-0000-4000-8002-000000000004";
const TENANT = "0c5a0000-0000-4000-8005-000000000001";
const KAMPALA = "Africa/Kampala";
/** A finished day well before any clock the suite runs on, and after the 2000-01-01 floor. */
const DATE = "2026-10-14";

const STAMP = Date.now();
const EMAIL = {
  managerA: `ops-db-mgr-a-${STAMP}@test.local`,
  managerB: `ops-db-mgr-b-${STAMP}@test.local`,
  superAdmin: `ops-db-sa-${STAMP}@test.local`,
  tenant: `ops-db-tenant-${STAMP}@test.local`,
};
const EMAILS = Object.values(EMAIL);

let managerA: TestUser;
let managerB: TestUser;
let superAdmin: TestUser;
let tenantUser: TestUser;

const device = (microgridIndex: number, dd: string) => `0c5a0000-0000-4000-8004-00000${microgridIndex}${dd.padStart(6, "0")}`;

const BALLAST_KEY = "0c5a0000-0000-4000-8009-0000000000ba";
const BUDGET = 41_943_040;

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  // Read when the root loads its platform plugins, on the first composition.
  vi.stubEnv("MGM_METERING_FIXTURES", "1");
  // The provider registry asks every source whether it serves the microgrid;
  // the OpenEMS one reads its configuration on a service client the product
  // builds from these names (src/lib/supabase/service.ts), and any
  // MGM_OPENEMS_* setting would send a microgrid to the environment's backend
  // first, as tenant-app/__tests__/usage.db.test.ts says. If those files read
  // other names, revisit.
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  for (const name of ["MGM_OPENEMS_MICROGRID_ID", "MGM_OPENEMS_URL", "MGM_OPENEMS_USERNAME", "MGM_OPENEMS_PASSWORD"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("OPENEMS_KEYCLOAK_TOKEN_URLS", "");
  await cleanupTestData({ orgIds: [ORG_A, ORG_B], userEmails: EMAILS });

  const svc = await serviceClient();
  const insert = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { error } = await svc.from(table).insert(rows as never);
    if (error) throw new Error(`[operations.db] ${table}: ${error.message}`);
  };
  await insert("organizations", [
    { id: ORG_A, name: "Operations DB Org A" },
    { id: ORG_B, name: "Operations DB Org B" },
  ]);
  await insert("communities", [
    { id: COMMUNITY_A, org_id: ORG_A, name: "Community A" },
    { id: COMMUNITY_B, org_id: ORG_B, name: "Community B" },
  ]);
  const sites: [number, string, string, string][] = [
    [1, MG, COMMUNITY_A, "Synthetic site"],
    [2, MG_LIMIT, COMMUNITY_A, "Limit site"],
    [3, MG_ZONE, COMMUNITY_A, "Zone site"],
    [4, MG_B, COMMUNITY_B, "Other organization's site"],
  ];
  for (const [index, id, community, name] of sites) {
    await insert("microgrids", { id, community_id: community, name, currency: "UGX", timezone: KAMPALA });
    const edge = `0c5a0000-0000-4000-8003-00000000000${index}`;
    await insert("edges", { id: edge, microgrid_id: id, name: `Edge ${index}`, openems_edge_id: `SYNTHETIC-EDGE-OPS-${index}` });
    // The case microgrids' device set (investigation-cases.md § 1): site
    // devices and three consumption meters, each linked to a unit.
    for (const d of CASE_DEVICES) {
      await insert("devices", {
        id: device(index, d.dd),
        edge_id: edge,
        name: `Device ${d.dd}`,
        device_type: d.type,
        openems_component_id: d.componentId,
      });
    }
  }
  const units: Record<string, unknown>[] = [];
  const links: Record<string, unknown>[] = [];
  for (const dd of ["11", "12", "13"]) {
    const unit = `0c5a0000-0000-4000-8005-0000000001${dd}`;
    units.push({ id: unit, microgrid_id: MG, display_name: `Unit ${dd}`, primary_phone: "+000000000000" });
    links.push({ tenant_id: unit, device_id: device(1, dd), role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: null });
  }
  await insert("tenants", [{ id: TENANT, microgrid_id: MG, display_name: "Unit T", primary_phone: "+000000000001" }, ...units]);
  await insert("tenant_devices", links);
  // The operations plugin is off without a row (defaultEnabled in
  // src/lib/plugins/bundled.ts); metering and community management are on.
  await setPlugin(ORG_A, OPERATIONS_PLUGIN_NAME, true);
  await setPlugin(ORG_B, OPERATIONS_PLUGIN_NAME, true);

  managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: ORG_A });
  managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: ORG_B });
  superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
  tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: TENANT });
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  clearBallast();
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
  await cleanupTestData({ orgIds: [ORG_A, ORG_B], userEmails: EMAILS });
}, 120_000);

afterEach(async () => {
  if (shouldSkip()) return;
  vi.restoreAllMocks();
  clearBallast();
  // Whatever a test turned off or changed.
  await setPlugin(ORG_A, OPERATIONS_PLUGIN_NAME, true);
  await setPlugin(ORG_A, "metering", null);
  const svc = await serviceClient();
  await svc.from("microgrids").update({ timezone: KAMPALA }).eq("id", MG_ZONE);
  // Ten running operations are a microgrid's limit, so each test ends the
  // ones it left. Written as the owner: it is test cleanup, not a path.
  ownerRun(
    `UPDATE public.operations SET status = 'cancelled', ended_at = now()
      WHERE status = 'running' AND org_id IN ('${ORG_A}', '${ORG_B}')`
  );
});

// ── Helpers ─────────────────────────────────────────────────────────────

async function setPlugin(orgId: string, plugin: string, enabled: boolean | null): Promise<void> {
  const svc = await serviceClient();
  if (enabled === null) {
    const { error } = await svc.from("mgm_plugins").delete().eq("org_id", orgId).eq("plugin_name", plugin);
    if (error) throw new Error(`[operations.db] mgm_plugins: ${error.message}`);
    return;
  }
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: orgId, plugin_name: plugin, version: OPERATIONS_PLUGIN_VERSION, enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[operations.db] mgm_plugins: ${error.message}`);
}

type Ops = OperationsCapabilityContract;

/** One request: compose with `user`'s client, run `fn`, dispose. A new composition each call, as a new request. */
async function step<T>(user: TestUser | { client: TestUser["client"] }, fn: (ops: Ops) => Promise<T>, org = ORG_A): Promise<T> {
  const composed = await composeOperations({ supabase: user.client, organizationId: org });
  if (!composed.ok) throw new Error(`composeOperations: ${composed.status} ${composed.code}`);
  try {
    return await fn(composed.data.operations);
  } finally {
    await composed.data.dispose();
  }
}

function must<T>(result: OperationsResult<T>): T {
  if (!result.ok) throw new Error(`step refused: ${result.status} ${result.code} ${result.message}`);
  return result.data;
}

const orgOf = (microgridId: string) => (microgridId === MG_B ? ORG_B : ORG_A);

const create = (user: TestUser = managerA, microgridId = MG, date = DATE) =>
  step(user, async (ops) => must(await ops.createInvestigation({ microgrid_id: microgridId, date })), orgOf(microgridId));

const capture = (id: string, attemptKey?: string, user: TestUser = managerA) =>
  step(user, (ops) => ops.captureEvidence(id, attemptKey ? { attemptKey } : {}));

const cancel = (id: string, user: TestUser = managerA) => step(user, (ops) => ops.cancelInvestigation(id));

const detail = (id: string, user: TestUser = managerA) => step(user, async (ops) => must(await ops.getInvestigation(id)));

/** A result that rests on `evidenceId` and passes both the structural check and the function's. */
const resultCiting = (evidenceId: string) => ({
  schema: "site-day-result/1",
  outcome: "answered",
  escalateTo: null,
  findings: [{ cat: "dark_low_battery", cites: [`${evidenceId}#/items/summary`] }],
  hypotheses: [],
  unavailable: [],
});

const writeResult = (id: string, evidenceId: string, user: TestUser = managerA) =>
  step(user, (ops) => ops.writeResult(id, resultCiting(evidenceId)));

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[operations.db] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

function ownerRun(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[operations.db] owner statement failed: ${result.output}`);
}

type Row = {
  id: string;
  status: string;
  failure_code: string | null;
  result: unknown;
  created_by: string | null;
  ended_by: string | null;
  ended_at: string | null;
};
const row = (id: string) =>
  ownerRows<Row>(`SELECT id, status, failure_code, result, created_by, ended_by, ended_at FROM public.operations WHERE id = '${id}'`)[0];
const evidence = (id: string) =>
  ownerRows<{ id: string; attempt_key: string; outcome: string; captured_by: string | null; captured_at: string }>(
    `SELECT id, attempt_key, outcome, captured_by, captured_at FROM public.operation_evidence WHERE operation_id = '${id}' AND attempt_key <> '${BALLAST_KEY}' ORDER BY captured_at`
  );

/** Reads the counted bytes and leaves room for none more, on `operationId`. */
function fillBudget(operationId: string): void {
  ownerRun(`DO $ballast$
    DECLARE v_counted bigint; v_size bigint;
    BEGIN
      DELETE FROM public.operation_evidence WHERE attempt_key = '${BALLAST_KEY}';
      SELECT (SELECT coalesce(sum(size), 0) FROM public.operation_evidence)
           + (SELECT coalesce(sum(result_size), 0) FROM public.operations) INTO v_counted;
      v_size := ${BUDGET} - v_counted;
      IF v_size < 1 THEN RAISE EXCEPTION 'ballast: the budget is already used (%)', v_counted; END IF;
      INSERT INTO public.operation_evidence
        (operation_id, microgrid_id, org_id, attempt_key, schema_name, outcome, content, size)
      SELECT id, microgrid_id, org_id, '${BALLAST_KEY}', 'site-day-evidence/1', 'refused', '{"synthetic": true}'::jsonb, v_size::integer
        FROM public.operations WHERE id = '${operationId}';
    END $ballast$`);
}

function clearBallast(): void {
  ownerRun(`DELETE FROM public.operation_evidence WHERE attempt_key = '${BALLAST_KEY}'`);
}

/** A stored read the way a capture leaves it, written past the function for a lock to hold. */
const holdRead = (op: Investigation, key: string) =>
  `  PERFORM 1 FROM public.operations WHERE id = '${op.id}' FOR UPDATE;
  INSERT INTO public.operation_evidence (operation_id, microgrid_id, org_id, attempt_key, schema_name, outcome, content, size)
  VALUES ('${op.id}', '${op.microgridId}', '${op.organizationId}', '${key}', 'site-day-evidence/1', 'read', '{"synthetic": true}'::jsonb, 19);`;

const holdCancel = (op: Investigation) =>
  `  PERFORM 1 FROM public.operations WHERE id = '${op.id}' FOR UPDATE;
  UPDATE public.operations SET status = 'cancelled', ended_at = now() WHERE id = '${op.id}';`;

const holdCompleted = (op: Investigation) =>
  `  PERFORM 1 FROM public.operations WHERE id = '${op.id}' FOR UPDATE;
  UPDATE public.operations SET status = 'completed', result = '{"synthetic": true}'::jsonb, result_size = 19, ended_at = now() WHERE id = '${op.id}';`;

function storedOf(outcome: OperationsResult<CaptureOutcome>) {
  return outcome.ok ? outcome.data.disposition : outcome.code;
}

const desc = describe.skipIf(shouldSkip());

// ── The full path ───────────────────────────────────────────────────────

desc("an investigation from start to finish", () => {
  it("creates, captures a real read, writes a result and completes, as the signed-in person", async () => {
    const created = await create();
    expect(created).toMatchObject({
      microgridId: MG,
      organizationId: ORG_A,
      windowDate: DATE,
      windowTz: KAMPALA,
      windowZone: "microgrid",
      status: "running",
      failureCode: null,
      result: null,
    });
    expect(row(created.id)).toMatchObject({ created_by: managerA.userId, status: "running" });

    const captured = must(await capture(created.id));
    expect(captured).toMatchObject({
      disposition: "stored",
      evidence: { outcome: "read" },
      investigation: { status: "running", failureCode: null },
    });
    if (captured.disposition !== "stored") throw new Error("expected stored");

    // What was stored is a parsed site-day-evidence/1 read of the operation's day.
    const stored = await detail(created.id);
    expect(stored.evidence).toHaveLength(1);
    const snapshot = stored.evidence[0].snapshot;
    expect(snapshot).not.toBeNull();
    expect(snapshot).toMatchObject({
      schema: "site-day-evidence/1",
      window: { date: DATE, tz: KAMPALA, zone: "microgrid", bins: expect.any(Number) },
      by: { provider: "synthetic" },
    });
    expect(Object.keys(snapshot!.items)).toEqual(expect.arrayContaining(["series", "summary", "carry_in", "src_battery"]));
    expect(evidence(created.id)[0]).toMatchObject({ id: captured.evidence.id, captured_by: managerA.userId });

    const completed = must(await writeResult(created.id, captured.evidence.id));
    expect(completed).toMatchObject({ id: created.id, status: "completed", failureCode: null });
    expect(completed.result).toMatchObject({ schema: "site-day-result/1", outcome: "answered" });
    expect(row(created.id)).toMatchObject({ status: "completed", ended_by: managerA.userId });

    const read = await detail(created.id);
    expect(read.investigation).toMatchObject({ status: "completed", result: completed.result });
    const listed = await step(managerA, async (ops) => must(await ops.listInvestigations(MG)));
    expect(listed.map((item) => item.id)).toContain(created.id);
  }, 120_000);

  it("refuses to create for a day that has not ended, and for one before the floor", async () => {
    const today = dayKeyInZone(Date.now(), KAMPALA);
    expect(await step(managerA, (ops) => ops.createInvestigation({ microgrid_id: MG, date: today }))).toMatchObject({
      ok: false,
      status: 422,
      code: "window_not_closed",
    });
    expect(await step(managerA, (ops) => ops.createInvestigation({ microgrid_id: MG, date: "1999-12-31" }))).toMatchObject({
      ok: false,
      status: 422,
      code: "window_too_early",
    });
  });

  it("refuses an eleventh running investigation of one microgrid, as a refusal", async () => {
    for (let i = 0; i < 10; i += 1) await create(managerA, MG_LIMIT, `2026-09-${String(i + 1).padStart(2, "0")}`);
    const eleventh = await step(managerA, (ops) => ops.createInvestigation({ microgrid_id: MG_LIMIT, date: "2026-09-20" }));
    expect(eleventh).toMatchObject({ ok: false, status: 409, code: "operation_running_limit" });
  }, 120_000);

  it("stores a refused read as evidence, ends the investigation at the third, and takes no more", async () => {
    // Metering off for the organization: its refusal is evidence (case C14).
    await setPlugin(ORG_A, "metering", false);
    const op = await create();
    const first = must(await capture(op.id));
    expect(first).toMatchObject({ disposition: "stored", evidence: { outcome: "refused" }, investigation: { status: "running" } });
    const snapshot = (await detail(op.id)).evidence[0].snapshot;
    expect(snapshot).toMatchObject({ items: { read: { reason: "metering_disabled", from: { status: 409, code: "metering_disabled" } } } });

    must(await capture(op.id));
    const third = must(await capture(op.id));
    expect(third).toMatchObject({
      disposition: "stored",
      investigation: { status: "failed", failureCode: "no_successful_read" },
    });
    expect(evidence(op.id)).toHaveLength(3);
    expect(await capture(op.id)).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
    expect(row(op.id)).toMatchObject({ status: "failed", failure_code: "no_successful_read", ended_by: managerA.userId });
  }, 120_000);

  it("ends the investigation failed with access_refused when metering refuses the person, storing nothing", async () => {
    const op = await create();
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValueOnce({
      outcome: "access_refused",
      status: 403,
      code: "metering_forbidden",
    });
    expect(must(await capture(op.id))).toEqual({
      disposition: "operation_failed",
      investigation: { status: "failed", failureCode: "access_refused" },
    });
    expect(evidence(op.id)).toHaveLength(0);
    expect(row(op.id)).toMatchObject({ status: "failed", failure_code: "access_refused", ended_by: managerA.userId });
  });

  it("ends the investigation window_changed, storing nothing, when the microgrid's zone changed after it began (O2)", async () => {
    const op = await create(managerA, MG_ZONE);
    const svc = await serviceClient();
    const { error } = await svc.from("microgrids").update({ timezone: "Europe/London" }).eq("id", MG_ZONE);
    expect(error).toBeNull();
    expect(must(await capture(op.id))).toEqual({
      disposition: "operation_failed",
      investigation: { status: "failed", failureCode: "window_changed" },
    });
    expect(evidence(op.id)).toHaveLength(0);
    expect(row(op.id)).toMatchObject({ status: "failed", failure_code: "window_changed" });
  }, 120_000);

  it("ends the investigation window_changed, not waiting, when the zone moved west and the day has not ended there (O2)", async () => {
    const op = await create(managerA, MG_ZONE);
    const svc = await serviceClient();
    const west = "America/Los_Angeles";
    const { error } = await svc.from("microgrids").update({ timezone: west }).eq("id", MG_ZONE);
    expect(error).toBeNull();
    // The suite's date is long past in every zone, so the clock cannot make
    // the day unfinished in the new zone; the read is the real one with the
    // two facts the step judges set as a western zone would give them.
    const original = MeteringCapability.prototype.captureSiteDay;
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockImplementationOnce(async function (this: MeteringCapability, query, window) {
      const real = await original.call(this, query, window);
      if (real.outcome !== "read") throw new Error(`expected a read, got ${real.outcome}`);
      return { ...real, zoneRead: { tz: west, zone: "microgrid" }, endedBeforeDay: true };
    });
    expect(must(await capture(op.id))).toEqual({
      disposition: "operation_failed",
      investigation: { status: "failed", failureCode: "window_changed" },
    });
    expect(evidence(op.id)).toHaveLength(0);
    expect(row(op.id)).toMatchObject({ status: "failed", failure_code: "window_changed" });
  }, 120_000);
});

// ── The restart exit ────────────────────────────────────────────────────

desc("state lives only in the database (the restart exit)", () => {
  it("continues one operation to completion from a new runtime, composer and client, step by step", async () => {
    // Process 1: create and capture, then discard everything in memory.
    const key = randomUUID();
    let operationId: string;
    let evidenceId: string;
    {
      const op = await create();
      operationId = op.id;
      const first = must(await capture(op.id, key));
      if (first.disposition !== "stored") throw new Error(`expected stored, got ${first.disposition}`);
      evidenceId = first.evidence.id;
    }
    await resetMgmRuntimeForTests();

    // Process 2: a new root, a new client for the same person, and nothing
    // but the operation's id. The read is there, and the old key repeats.
    const fresh = { client: clientAs(managerA.jwt) };
    const afterRestart = await step(fresh, async (ops) => must(await ops.getInvestigation(operationId)));
    expect(afterRestart.investigation).toMatchObject({ id: operationId, status: "running" });
    expect(afterRestart.evidence.map((e) => e.id)).toEqual([evidenceId]);
    expect(afterRestart.evidence[0].snapshot).not.toBeNull();

    expect(must(await step(fresh, (ops) => ops.captureEvidence(operationId, { attemptKey: key })))).toMatchObject({
      disposition: "repeated",
      evidence: { id: evidenceId },
    });
    // A new key after the read is refused: the read already stands.
    expect(await step(fresh, (ops) => ops.captureEvidence(operationId))).toMatchObject({ ok: false, status: 409, code: "operation_read_captured" });
    const completed = must(await step(fresh, (ops) => ops.writeResult(operationId, resultCiting(evidenceId))));
    expect(completed.status).toBe("completed");
    await resetMgmRuntimeForTests();

    // Process 3: the finished investigation, as a stranger to the first two.
    const third = { client: clientAs(managerA.jwt) };
    const finished = await step(third, async (ops) => must(await ops.getInvestigation(operationId)));
    expect(finished.investigation).toMatchObject({ status: "completed", result: completed.result });
    expect(finished.evidence).toHaveLength(1);
    // The old key still answers with the stored record, and a new attempt is refused as ended.
    expect(must(await step(third, (ops) => ops.captureEvidence(operationId, { attemptKey: key })))).toMatchObject({
      disposition: "repeated",
      investigation: { status: "completed" },
    });
    expect(await step(third, (ops) => ops.captureEvidence(operationId))).toMatchObject({ ok: false, code: "operation_not_running" });
    expect(await step(third, (ops) => ops.cancelInvestigation(operationId))).toMatchObject({ ok: false, code: "operation_not_running" });
  }, 180_000);

  it("carries a refused attempt over a restart, and the retry reads the day", async () => {
    await setPlugin(ORG_A, "metering", false);
    const op = await create();
    const first = must(await capture(op.id));
    expect(first).toMatchObject({ disposition: "stored", evidence: { outcome: "refused" } });
    await resetMgmRuntimeForTests();

    await setPlugin(ORG_A, "metering", null);
    const second = must(await step({ client: clientAs(managerA.jwt) }, (ops) => ops.captureEvidence(op.id)));
    expect(second).toMatchObject({ disposition: "stored", evidence: { outcome: "read" }, investigation: { status: "running" } });
    const stored = await detail(op.id);
    expect(stored.evidence.map((e) => e.outcome)).toEqual(["refused", "read"]);
    expect(stored.evidence.every((e) => e.snapshot !== null)).toBe(true);
  }, 180_000);

  it("holds no operation state in the composition: a disposed one cannot continue it", async () => {
    const op = await create();
    const composed = await composeOperations({ supabase: managerA.client, organizationId: ORG_A });
    if (!composed.ok) throw new Error(composed.code);
    const { operations } = composed.data;
    await composed.data.dispose();
    expect(await operations.captureEvidence(op.id)).toMatchObject({ ok: false, code: "operations_composition_disposed" });
    expect(evidence(op.id)).toHaveLength(0);
    expect(row(op.id).status).toBe("running");
  });
});

// ── The second-tab exit ─────────────────────────────────────────────────

desc("two composers on one operation (the second-tab exit)", () => {
  const tabB = () => ({ client: clientAs(managerA.jwt) });

  it("two captures with different keys at once store one read; the other is refused as the read standing", async () => {
    for (let trial = 0; trial < 3; trial += 1) {
      const op = await create();
      const other = tabB();
      const [one, two] = await Promise.all([
        step(managerA, (ops) => ops.captureEvidence(op.id, { attemptKey: randomUUID() })),
        step(other, (ops) => ops.captureEvidence(op.id, { attemptKey: randomUUID() })),
      ]);
      const answers = [storedOf(one), storedOf(two)].sort();
      expect(answers, `trial ${trial}`).toEqual(["operation_read_captured", "stored"]);
      expect(evidence(op.id)).toHaveLength(1);
      expect(row(op.id)).toMatchObject({ status: "running", failure_code: null });
    }
  }, 180_000);

  it("two captures with one key at once store one record; the other gets it back", async () => {
    const op = await create();
    const key = randomUUID();
    const [one, two] = await Promise.all([
      step(managerA, (ops) => ops.captureEvidence(op.id, { attemptKey: key })),
      step(tabB(), (ops) => ops.captureEvidence(op.id, { attemptKey: key })),
    ]);
    expect([storedOf(one), storedOf(two)].sort()).toEqual(["repeated", "stored"]);
    const rows = evidence(op.id);
    expect(rows).toHaveLength(1);
    const ids = [one, two].map((r) => (r.ok && "evidence" in r.data ? r.data.evidence.id : null));
    expect(ids[0]).toBe(rows[0].id);
    expect(ids[1]).toBe(rows[0].id);
  }, 120_000);

  it("a capture racing a cancel: the evidence never lands after the cancel", async () => {
    for (let trial = 0; trial < 3; trial += 1) {
      const op = await create();
      const [captured, cancelled] = await Promise.all([
        step(managerA, (ops) => ops.captureEvidence(op.id)),
        step(tabB(), (ops) => ops.cancelInvestigation(op.id)),
      ]);
      // A cancel always finds a running operation or an ended one, and ends it as cancelled once.
      expect(cancelled, `trial ${trial}`).toMatchObject({ ok: true, data: { status: "cancelled" } });
      const final = row(op.id);
      expect(final.status).toBe("cancelled");
      const stored = evidence(op.id);
      if (captured.ok) {
        // The capture committed first, so its record is older than the cancel.
        expect(captured.data.disposition).toBe("stored");
        expect(stored).toHaveLength(1);
        expect(Date.parse(stored[0].captured_at)).toBeLessThanOrEqual(Date.parse(final.ended_at!));
      } else {
        expect(captured).toMatchObject({ status: 409, code: "operation_not_running" });
        expect(stored).toHaveLength(0);
      }
    }
  }, 180_000);

  it("a result racing a cancel: exactly one wins and the other is refused as ended", async () => {
    for (let trial = 0; trial < 3; trial += 1) {
      const op = await create();
      const first = must(await capture(op.id));
      if (first.disposition !== "stored") throw new Error("expected stored");
      const [written, cancelled] = await Promise.all([
        step(managerA, (ops) => ops.writeResult(op.id, resultCiting(first.evidence.id))),
        step(tabB(), (ops) => ops.cancelInvestigation(op.id)),
      ]);
      expect([written.ok, cancelled.ok].filter(Boolean), `trial ${trial}`).toHaveLength(1);
      const final = row(op.id);
      if (written.ok) {
        expect(cancelled).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
        expect(final).toMatchObject({ status: "completed" });
        expect(final.result).not.toBeNull();
      } else {
        expect(written).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
        expect(final).toMatchObject({ status: "cancelled", result: null });
      }
    }
  }, 180_000);

  it("two results at once complete it once", async () => {
    const op = await create();
    const first = must(await capture(op.id));
    if (first.disposition !== "stored") throw new Error("expected stored");
    const [one, two] = await Promise.all([
      step(managerA, (ops) => ops.writeResult(op.id, resultCiting(first.evidence.id))),
      step(tabB(), (ops) => ops.writeResult(op.id, resultCiting(first.evidence.id))),
    ]);
    expect([one.ok, two.ok].filter(Boolean)).toHaveLength(1);
    const loser = one.ok ? two : one;
    expect(loser).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
    expect(row(op.id)).toMatchObject({ status: "completed" });
  }, 120_000);

  it("two cancels at once cancel it once", async () => {
    const op = await create();
    const [one, two] = await Promise.all([cancel(op.id), step(tabB(), (ops) => ops.cancelInvestigation(op.id))]);
    expect([one.ok, two.ok].filter(Boolean)).toHaveLength(1);
    expect(one.ok ? two : one).toMatchObject({ ok: false, code: "operation_not_running" });
    expect(row(op.id).status).toBe("cancelled");
  });

  describe("with the first tab's effect held in an open transaction, so the step meets the function's lock", () => {
    it("a capture waiting for a cancel is refused, and nothing is stored", async () => {
      const op = await create();
      const { holder, contender } = await raceAgainstHeldTransaction(holdCancel(op), () => capture(op.id));
      expect(holder.ok, holder.output).toBe(true);
      expect(contender).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
      expect(evidence(op.id)).toHaveLength(0);
      expect(row(op.id)).toMatchObject({ status: "cancelled", failure_code: null });
    }, 120_000);

    it("a capture with another key waiting for a read is refused as the read standing", async () => {
      const op = await create();
      const { holder, contender } = await raceAgainstHeldTransaction(holdRead(op, randomUUID()), () => capture(op.id, randomUUID()));
      expect(holder.ok, holder.output).toBe(true);
      expect(contender).toMatchObject({ ok: false, status: 409, code: "operation_read_captured" });
      expect(evidence(op.id)).toHaveLength(1);
      expect(row(op.id)).toMatchObject({ status: "running" });
    }, 120_000);

    it("a capture with the same key waiting for the first tab's record gets that record", async () => {
      const op = await create();
      const key = randomUUID();
      const { holder, contender } = await raceAgainstHeldTransaction(holdRead(op, key), () => capture(op.id, key));
      expect(holder.ok, holder.output).toBe(true);
      const stored = evidence(op.id);
      expect(stored).toHaveLength(1);
      expect(contender).toMatchObject({ ok: true, data: { disposition: "repeated", evidence: { id: stored[0].id, outcome: "read" } } });
    }, 120_000);

    it("a result waiting for a cancel is refused and leaves the operation cancelled with no result", async () => {
      const op = await create();
      const first = must(await capture(op.id));
      if (first.disposition !== "stored") throw new Error("expected stored");
      const { holder, contender } = await raceAgainstHeldTransaction(holdCancel(op), () => writeResult(op.id, first.evidence.id));
      expect(holder.ok, holder.output).toBe(true);
      expect(contender).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
      expect(row(op.id)).toMatchObject({ status: "cancelled", result: null });
    }, 120_000);

    it("a result waiting for another result is refused and keeps the first", async () => {
      const op = await create();
      const first = must(await capture(op.id));
      if (first.disposition !== "stored") throw new Error("expected stored");
      const { holder, contender } = await raceAgainstHeldTransaction(holdCompleted(op), () => writeResult(op.id, first.evidence.id));
      expect(holder.ok, holder.output).toBe(true);
      expect(contender).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
      expect(row(op.id).result).toEqual({ synthetic: true });
    }, 120_000);

    it("a cancel waiting for a result is refused and keeps the result", async () => {
      const op = await create();
      const { holder, contender } = await raceAgainstHeldTransaction(holdCompleted(op), () => cancel(op.id));
      expect(holder.ok, holder.output).toBe(true);
      expect(contender).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
      expect(row(op.id)).toMatchObject({ status: "completed" });
    }, 120_000);
  });
});

// ── What the database refuses, in the shape it arrives ──────────────────

desc("the database's refusals, mapped by DETAIL", () => {
  it("answers a result over the size bound as a typed 422, not a server fault (SQLSTATE 54000)", async () => {
    const op = await create();
    const first = must(await capture(op.id));
    if (first.disposition !== "stored") throw new Error("expected stored");
    // 21 citations in one list: within the form, over the list cap. The
    // capability's own check would not stop it (it does not count lists
    // here), so it reaches the function through the repository.
    const cites = Array.from({ length: 21 }, (_, i) => `${first.evidence.id}#/items/m${i}`);
    const big = { ...resultCiting(first.evidence.id), findings: [{ cat: "dark_low_battery", cites }] };
    const answer = await createSupabaseOperationsRepository(managerA.client).recordResult(op.id, big);
    expect(answer.error).toMatchObject({ code: "54000", details: "result_too_large" });
    expect(fromDatabaseRefusal(answer.error!)).toMatchObject({ ok: false, status: 422, code: "result_too_large" });
    expect(row(op.id).status).toBe("running");
  }, 120_000);

  it("answers a full evidence budget as a typed 409, not a server fault (SQLSTATE 53400), leaving the operation running", async () => {
    const op = await create();
    const first = must(await capture(op.id));
    if (first.disposition !== "stored") throw new Error("expected stored");
    fillBudget(op.id);
    const written = await writeResult(op.id, first.evidence.id);
    expect(written).toMatchObject({ ok: false, status: 409, code: "evidence_budget_full" });
    expect(row(op.id)).toMatchObject({ status: "running", result: null });
    // The allowance clears as retention deletes; once it does the same step completes.
    clearBallast();
    expect(must(await writeResult(op.id, first.evidence.id)).status).toBe("completed");
  }, 120_000);

  it("answers a capture that would take the budget over as the operation failing, returned not raised", async () => {
    const op = await create();
    fillBudget(op.id);
    expect(must(await capture(op.id))).toEqual({
      disposition: "operation_failed",
      investigation: { status: "failed", failureCode: "evidence_budget_full" },
    });
    clearBallast();
    expect(evidence(op.id)).toHaveLength(0);
  }, 120_000);

  it("answers a result without evidence as a typed 409", async () => {
    const op = await create();
    expect(await step(managerA, (ops) => ops.writeResult(op.id, resultCiting(randomUUID())))).toMatchObject({
      ok: false,
      status: 409,
      code: "result_evidence_missing",
    });
  });

  it("answers a citation of evidence the operation does not hold as a typed 422 naming the check", async () => {
    const op = await create();
    must(await capture(op.id));
    expect(await step(managerA, (ops) => ops.writeResult(op.id, resultCiting(randomUUID())))).toMatchObject({
      ok: false,
      status: 422,
      code: "result_citation_invalid",
      reason: "citation_evidence",
    });
  });

  it("answers a result the structural check passes and the function's outcome rule refuses, naming the check", async () => {
    const op = await create();
    const first = must(await capture(op.id));
    if (first.disposition !== "stored") throw new Error("expected stored");
    // The result says evidence_limited, but nothing in it limits the answer
    // and the operation's window zone is its microgrid's. The schema cannot
    // see the window zone, so only the function refuses (an escalation
    // without a role, or the reverse, the schema refuses itself).
    const bad = { ...resultCiting(first.evidence.id), outcome: "evidence_limited" };
    expect(await step(managerA, (ops) => ops.writeResult(op.id, bad))).toMatchObject({
      ok: false,
      status: 422,
      code: "result_shape_invalid",
      reason: "outcome_limited",
    });
    expect(row(op.id).status).toBe("running");
  }, 120_000);

  it("answers the plugin being off at the function, whatever the capability believes, as a typed 409 (SQLSTATE 55000)", async () => {
    const op = await create();
    await setPlugin(ORG_A, OPERATIONS_PLUGIN_NAME, false);
    const answer = await createSupabaseOperationsRepository(managerA.client).transition(op.id, "cancelled", null);
    expect(answer.error).toMatchObject({ code: "55000", details: "operations_disabled" });
    expect(fromDatabaseRefusal(answer.error!)).toMatchObject({ status: 409, code: "operations_disabled" });
    expect(row(op.id).status).toBe("running");
  });
});

// ── The gate and who may act ────────────────────────────────────────────

desc("the plugin gate", () => {
  it("refuses to compose while the plugin is off, and when no row says on (it is off by default)", async () => {
    await setPlugin(ORG_A, OPERATIONS_PLUGIN_NAME, false);
    expect(await composeOperations({ supabase: managerA.client, organizationId: ORG_A })).toMatchObject({
      ok: false,
      status: 409,
      code: "operations_disabled",
    });
    await setPlugin(ORG_A, OPERATIONS_PLUGIN_NAME, null);
    expect(await composeOperations({ supabase: managerA.client, organizationId: ORG_A })).toMatchObject({
      ok: false,
      status: 409,
      code: "operations_disabled",
    });
  });

  it("refuses each writing step turned off after composition, and still reads", async () => {
    const op = await create();
    const first = must(await capture(op.id));
    if (first.disposition !== "stored") throw new Error("expected stored");
    const composed = await composeOperations({ supabase: managerA.client, organizationId: ORG_A });
    if (!composed.ok) throw new Error(composed.code);
    try {
      const ops = composed.data.operations;
      await setPlugin(ORG_A, OPERATIONS_PLUGIN_NAME, false);
      const disabled = { ok: false, status: 409, code: "operations_disabled" };
      expect(await ops.createInvestigation({ microgrid_id: MG, date: DATE })).toMatchObject(disabled);
      expect(await ops.captureEvidence(op.id)).toMatchObject(disabled);
      expect(await ops.writeResult(op.id, resultCiting(first.evidence.id))).toMatchObject(disabled);
      expect(await ops.cancelInvestigation(op.id)).toMatchObject(disabled);
      // Stored investigations stay readable (evidence § 10).
      expect(await ops.getInvestigation(op.id)).toMatchObject({ ok: true });
      expect(await ops.listInvestigations(MG)).toMatchObject({ ok: true });
    } finally {
      await composed.data.dispose();
    }
    expect(row(op.id).status).toBe("running");
  }, 120_000);
});

desc("who may act", () => {
  it("refuses a tenant-only account at the composer, and at the function", async () => {
    expect(await composeOperations({ supabase: tenantUser.client, organizationId: ORG_A })).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_forbidden",
    });
    const answer = await createSupabaseOperationsRepository(tenantUser.client).createOperation({
      microgridId: MG,
      windowDate: DATE,
      windowTz: KAMPALA,
      windowZone: "microgrid",
    });
    expect(answer.error).toMatchObject({ details: "operations_forbidden" });
    expect(fromDatabaseRefusal(answer.error!)).toMatchObject({ status: 403, code: "operations_forbidden" });
  });

  it("refuses another organization's manager, and answers 'not found' to their reads of this organization's operations", async () => {
    expect(await composeOperations({ supabase: managerB.client, organizationId: ORG_A })).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_forbidden",
    });
    const op = await create();
    // Their own organization's composer: the operation is invisible to them (RLS).
    expect(await step(managerB, (ops) => ops.getInvestigation(op.id), ORG_B)).toMatchObject({ ok: false, status: 404, code: "operations_not_found" });
    expect(await step(managerB, (ops) => ops.cancelInvestigation(op.id), ORG_B)).toMatchObject({ ok: false, status: 404 });
    expect(await step(managerB, (ops) => ops.createInvestigation({ microgrid_id: MG, date: DATE }), ORG_B)).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_scope_mismatch",
    });
    expect(row(op.id).status).toBe("running");
  });

  it("refuses a super admin acting through one organization on another's operation", async () => {
    const op = await create(managerB, MG_B);
    // The database lets a super admin act everywhere; the composer's scope does not.
    expect(await step(superAdmin, (ops) => ops.getInvestigation(op.id), ORG_A)).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_scope_mismatch",
    });
    expect(await step(superAdmin, (ops) => ops.captureEvidence(op.id), ORG_A)).toMatchObject({ ok: false, code: "operations_scope_mismatch" });
    expect(await step(superAdmin, (ops) => ops.cancelInvestigation(op.id), ORG_A)).toMatchObject({ ok: false, code: "operations_scope_mismatch" });
    expect(evidence(op.id)).toHaveLength(0);
    expect(row(op.id).status).toBe("running");
    // Through the right organization the same person may act.
    expect(await step(superAdmin, (ops) => ops.cancelInvestigation(op.id), ORG_B)).toMatchObject({ ok: true, data: { status: "cancelled" } });
    expect(row(op.id)).toMatchObject({ status: "cancelled", ended_by: superAdmin.userId });
  });

  it("refuses a microgrid of another organization at creation", async () => {
    expect(await step(managerA, (ops) => ops.createInvestigation({ microgrid_id: MG_B, date: DATE }))).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_scope_mismatch",
    });
  });
});
