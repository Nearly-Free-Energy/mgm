/**
 * The assistant's run on the investigation page, against the database (#133
 * A3-10): what a run leaves in `operation_agent_runs` for each way the
 * scripted double can end, what the page reads back from it through the
 * person's own client (the table's `FOR SELECT` policy), that the history is
 * still there after a reload, that a stale reservation reads as expired, and
 * that the organization's cap of 50 runs in 24 hours is counted, shown and
 * refused by the database.
 *
 *   - the run view and the investigation view's actions are loaded through
 *     their own loaders with a real session, so the capability, the reader's
 *     queries and the policies are what is under test, not a fake;
 *   - a run's end is recorded for a success, a limit, an abort, a cancel, a
 *     Continue from another tab, a harness that threw and a reservation that
 *     never ended; no prose is stored (the table has no column for it);
 *   - the cap is the database's: the page counts what the function counts and
 *     does not offer Ask once it is reached, and the route's step is refused
 *     by the database (`agent_run_cap_reached`) with nothing recorded.
 *
 * Requires a running local Supabase (same harness as rls.test.ts);
 * `SKIP_RLS_TESTS=1` skips it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  clientAs,
  createTestUser,
  LOCAL_SUPABASE_URL,
  mintAgentJwt,
  mintServiceRoleJwt,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import { createFmt } from "@/lib/gui/fmt";
import type { Value } from "@/lib/gui/contract";
import type { SurfaceRequest } from "@/lib/gui/surface";
import type { Harness } from "@/lib/assistant/harness/ports";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, CASE_VARIANTS, type CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import { MeteringCapability } from "@/lib/metering/capability";
import { ASSISTANT_PLUGIN_NAME, OPERATIONS_PLUGIN_NAME, OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { ASSISTANT_RUN_CAP } from "../assistant-run";
import { assistedStep } from "../assisted-compose";
import { currentAssistedRun } from "../assisted-model";
import { assistStepDigest } from "../surface/assist-notice";
import type { AssistedStepResult } from "../assisted-step";
import { composeOperations } from "../compose";
import {
  ASSIST_RUN_EXISTS_REASON,
  COMPLETED_RUN_STATUS_WORDS,
  NO_RUN_ASSISTANT_OFF_NEXT_STEP,
  NO_RUN_NEXT_STEP,
  RESULT_SOURCE_WORDS,
  RUN_CAP_SPENT_WORDS,
  RUN_ENDED_WHILE_WORKING_WORDS,
  RUN_FIGURES_NOT_RECORDED_WORDS,
  RUN_NEXT_STEP,
  RUN_STATUS_WORDS,
  RUN_STOP_WORDS,
} from "../copy";
import { captureAllCases, type CapturedCase } from "../investigator/__tests__/case-evidence";
import type { OperationsCapabilityContract, OperationsResult } from "../repository";
import { continueInvestigation, startInvestigation } from "../start";
import { OPERATIONS_SURFACE } from "../surface";
import { loadInvestigation } from "../surface/investigation";
import { loadInvestigationRun } from "../surface/investigation-run";
import { BUDGETS, echoHarness, type EchoOptions } from "./assisted-helpers";

const ORG = "0c5b0000-0000-4000-8000-0000000000b3";
const OTHER_ORG = "0c5b0000-0000-4000-8000-0000000000b4";
const COMMUNITY = "0c5b0000-0000-4000-8001-0000000000b3";
const OTHER_COMMUNITY = "0c5b0000-0000-4000-8001-0000000000b4";
const OTHER_MICROGRID = "0c5b0000-0000-4000-8002-0000000009b4";
const TENANT = "0c5b0000-0000-4000-8004-0000000000b3";
const microgridOf = (id: CaseId) => `0c5b0000-0000-4000-8002-0000000008${id.slice(1)}`;

const STAMP = Date.now();
const EMAIL = {
  manager: `run-hist-mgr-${STAMP}@test.local`,
  other: `run-hist-oth-${STAMP}@test.local`,
  tenant: `run-hist-ten-${STAMP}@test.local`,
};
/** The figures a run writes when it ends. */
const FIGURE_KEYS = ["run_steps", "run_tool_calls", "run_usage_in", "run_usage_out", "run_cost", "run_latency"];

let manager: TestUser;
let other: TestUser;
let tenant: TestUser;
let cases: Record<CaseId, CapturedCase>;

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  vi.stubEnv("MGM_METERING_FIXTURES", "1");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  for (const name of ["MGM_OPENEMS_MICROGRID_ID", "MGM_OPENEMS_URL", "MGM_OPENEMS_USERNAME", "MGM_OPENEMS_PASSWORD"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("OPENEMS_KEYCLOAK_TOKEN_URLS", "");
  await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: Object.values(EMAIL) });

  const svc = await serviceClient();
  const insert = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { error } = await svc.from(table).insert(rows as never);
    if (error) throw new Error(`[run-history.db] ${table}: ${error.message}`);
  };
  await insert("organizations", [
    { id: ORG, name: "Run History Org" },
    { id: OTHER_ORG, name: "Run History Other Org" },
  ]);
  await insert("communities", [
    { id: COMMUNITY, org_id: ORG, name: "Community" },
    { id: OTHER_COMMUNITY, org_id: OTHER_ORG, name: "Other community" },
  ]);
  await insert("microgrids", [
    ...CASES.map((c) => ({
      id: microgridOf(c.id),
      community_id: COMMUNITY,
      name: `Case ${c.id}`,
      currency: "UGX",
      timezone: CASE_VARIANTS[c.microgrid].zone,
    })),
    { id: OTHER_MICROGRID, community_id: OTHER_COMMUNITY, name: "Other site", currency: "UGX", timezone: "Africa/Kampala" },
  ]);
  await setPlugin(ORG, OPERATIONS_PLUGIN_NAME, true);
  await setPlugin(ORG, ASSISTANT_PLUGIN_NAME, true);
  await setPlugin(OTHER_ORG, OPERATIONS_PLUGIN_NAME, true);
  await setPlugin(OTHER_ORG, ASSISTANT_PLUGIN_NAME, true);
  await insert("tenants", { id: TENANT, microgrid_id: microgridOf("C04"), display_name: "Unit T", primary_phone: "+000000000001" });
  manager = await createTestUser({ email: EMAIL.manager, role: "org_manager", scopeId: ORG });
  tenant = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: TENANT });
  other = await createTestUser({ email: EMAIL.other, role: "org_manager", scopeId: OTHER_ORG });

  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  try {
    cases = await captureAllCases();
  } finally {
    vi.useRealTimers();
  }
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
  await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: Object.values(EMAIL) });
}, 120_000);

afterEach(async () => {
  if (shouldSkip()) return;
  vi.restoreAllMocks();
  await setPlugin(ORG, OPERATIONS_PLUGIN_NAME, true);
  await setPlugin(ORG, ASSISTANT_PLUGIN_NAME, true);
  // Test cleanup, as the owner (the run goes with its operation): the table takes no write from any API role.
  let last = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const cleared = runAsDatabaseOwner(`DELETE FROM public.operations WHERE org_id IN ('${ORG}', '${OTHER_ORG}')`);
    if (cleared.ok) return;
    last = cleared.output;
  }
  throw new Error(`[run-history.db] cleanup failed: ${last}`);
}, 120_000);

async function setPlugin(org: string, plugin: string, enabled: boolean): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: org, plugin_name: plugin, version: OPERATIONS_PLUGIN_VERSION, enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[run-history.db] mgm_plugins: ${error.message}`);
}

/** What the table holds, read with the service client (a read; the table's SELECT grant). */
async function runRows(id: string) {
  const svc = await serviceClient();
  const { data, error } = await svc
    .from("operation_agent_runs")
    .select("status, steps, tool_calls, harness_id, model_config_id, latency_ms, ended_at, started_by, trace")
    .eq("operation_id", id);
  if (error) throw new Error(`[run-history.db] operation_agent_runs: ${error.message}`);
  return data as {
    status: string;
    steps: number;
    tool_calls: number;
    harness_id: string;
    model_config_id: string;
    latency_ms: number;
    ended_at: string | null;
    started_by: string | null;
    trace: { kind: string }[];
  }[];
}

async function operationRow(id: string) {
  const svc = await serviceClient();
  const { data, error } = await svc.from("operations").select("status, result, microgrid_id").eq("id", id).single();
  if (error) throw new Error(`[run-history.db] operations: ${error.message}`);
  return data as { status: string; result: unknown; microgrid_id: string };
}

async function step<T>(fn: (ops: OperationsCapabilityContract) => Promise<T>, user: TestUser = manager, org = ORG): Promise<T> {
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

/** A start that stops after its capture, with the case's snapshot stored in the case's window. */
async function startCase(id: CaseId): Promise<string> {
  const { c, capture } = cases[id];
  vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValueOnce(capture);
  const started = await step((ops) => startInvestigation(ops, { microgrid_id: microgridOf(id), date: c.date }, { stopAfterCapture: true }));
  if (!started.ok || started.data.outcome !== "captured") throw new Error(`start did not capture: ${JSON.stringify(started)}`);
  return started.data.investigation.id;
}

/** A running investigation that holds nothing, with the day's capture ready for a step that reads it. */
async function createOnly(id: CaseId): Promise<string> {
  vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValue(cases[id].capture);
  return (await step(async (ops) => must(await ops.createInvestigation({ microgrid_id: microgridOf(id), date: cases[id].c.date })))).id;
}

/** A running investigation of the other organization, created by its own manager (no capture: the page reads its run history only). */
async function createOtherOrgInvestigation(): Promise<string> {
  vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValue(cases.C04.capture);
  return (
    await step(
      async (ops) => must(await ops.createInvestigation({ microgrid_id: OTHER_MICROGRID, date: cases.C04.c.date })),
      other,
      OTHER_ORG
    )
  ).id;
}

const NO_READS = { read: async () => ({ ok: false as const, code: "not_listed" as const }) };

/** One request of the route's shape: compose, then the assistant's gate and the step, then dispose. */
async function assist(
  operationId: string,
  options: EchoOptions & { signal?: AbortSignal; harness?: ReturnType<typeof echoHarness> | (() => Harness); budgets?: typeof BUDGETS } = {}
): Promise<AssistedStepResult> {
  const composed = await composeOperations({ supabase: manager.client, organizationId: ORG });
  if (!composed.ok) return { ok: false, failure: composed, investigationId: null };
  try {
    return await assistedStep({
      supabase: manager.client,
      organizationId: ORG,
      operations: composed.data.operations,
      operationId,
      microgridId: (await operationRow(operationId)).microgrid_id,
      reads: NO_READS,
      harness: (options.harness as never) ?? echoHarness(options),
      budgets: options.budgets ?? BUDGETS,
      // The step's digest, as the host sends it with the confirmation (#411).
      confirmation: {
        digest: assistStepDigest({ run: await currentAssistedRun(), organizationId: ORG, operationId }),
      },
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } finally {
    await composed.data.dispose();
  }
}

// ── What the page reads ─────────────────────────────────────────────────

const fmt = createFmt({ locale: "en-GB" });
const request = (operationId: string, microgridId: string, user: TestUser = manager, org = ORG): SurfaceRequest => ({
  supabase: user.client,
  user: { id: user.userId } as never,
  roles: [],
  organizationId: org,
  params: { id: microgridId, operationId },
  search: new URLSearchParams(),
  locale: "en-GB",
  now: new Date(),
  fmt,
});

const textOf = (value: Value | undefined): string => (value && "text" in value ? value.text : "");

/** The run view, loaded as the host loads it for the person's session, as a flat map of key to value. */
async function runPage(operationId: string, user: TestUser = manager, org = ORG) {
  const microgridId = (await operationRow(operationId)).microgrid_id;
  const loaded = await loadInvestigationRun(request(operationId, microgridId, user, org));
  if (!loaded.ok) return { refused: loaded.status } as const;
  const fields = Object.fromEntries(loaded.model.body.sections.flatMap((s) => s.fields.map((f) => [f.key, f.value] as const)));
  return { model: loaded.model, fields } as const;
}
type RunPage = Awaited<ReturnType<typeof runPage>>;
function pageOf(page: RunPage) {
  if ("refused" in page) throw new Error(`run view refused: ${page.refused}`);
  return page;
}

/** The investigation view's actions, as the page offers them to the person. */
async function offered(operationId: string, user: TestUser = manager, org = ORG): Promise<string[]> {
  const microgridId = (await operationRow(operationId)).microgrid_id;
  const loaded = await loadInvestigation(request(operationId, microgridId, user, org));
  if (!loaded.ok) throw new Error(`investigation view refused: ${loaded.status}`);
  return loaded.model.actions.map((a) => a.action);
}

/**
 * The operation's run reservation 11 minutes on, still `running` in the table (no reserve has swept it). The guard keeps a run's
 * start fixed, so the row is written again, as the owner, started earlier.
 */
function ageReservation(operationId: string): void {
  const aged = runAsDatabaseOwner(
    `DO $age$ BEGIN
       DELETE FROM public.operation_agent_runs WHERE operation_id = '${operationId}';
       INSERT INTO public.operation_agent_runs (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, started_at)
         SELECT id, microgrid_id, org_id, 'scripted', '1', 'scripted-echo', now() - interval '11 minutes'
           FROM public.operations WHERE id = '${operationId}';
     END $age$`
  );
  if (!aged.ok) throw new Error(`[run-history.db] age failed: ${aged.output}`);
}

const reserve = (operationId: string) =>
  step(async (ops) => must(await ops.reserveAssistantRun(operationId, { harnessId: "scripted", harnessVersion: "1", modelConfigId: "scripted-echo" })));

const ASK = "operations.assist-investigation";
const CONTINUE = "operations.continue-investigation";
const CANCEL = "operations.cancel-investigation";

/** What the action's `available()` answers for the id, the way the host asks it. */
async function askAvailable(operationId: string): Promise<true | string> {
  const action = OPERATIONS_SURFACE.actions!.find((a) => a.id === ASK)!;
  const answers = await action.available!(
    { supabase: manager.client, user: { id: manager.userId } as never, roles: [], organizationId: ORG } as never,
    [operationId]
  );
  return answers[operationId];
}

const desc = describe.skipIf(shouldSkip());

desc("a run's record, and what the page reads of it", () => {
  it("records a completed run and shows that an assisted run is recorded for the investigation, after a reload", async () => {
    const operationId = await startCase("C04");
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "completed" } });

    const [row] = await runRows(operationId);
    expect(row).toMatchObject({ status: "completed", steps: 3, tool_calls: 2, harness_id: "scripted", model_config_id: "scripted-echo" });

    // Read through the person's own client, twice, as two page loads: the history is the same each time.
    const first = pageOf(await runPage(operationId));
    const reloaded = pageOf(await runPage(operationId));
    expect(reloaded.fields).toEqual(first.fields);
    expect(first.fields.run_status).toMatchObject({ v: "completed" });
    expect(textOf(first.fields.run_note)).toBe(RUN_STATUS_WORDS.completed);
    expect(textOf(first.fields.run_harness)).toBe("scripted 1");
    expect(textOf(first.fields.run_model)).toBe("scripted-echo");
    expect(first.fields.run_steps).toMatchObject({ v: 3 });
    expect(first.fields.run_tool_calls).toMatchObject({ v: 2 });
    expect(first.fields.run_ended).toBeDefined();
    expect(textOf(first.fields.result_source)).toBe(RESULT_SOURCE_WORDS.assistant);
    expect(first.fields.run_stop).toBeUndefined();
    // A completed investigation offers nothing more.
    expect(await offered(operationId)).toEqual([]);
    // Nothing that names the person who started the run, and no trace, is on the page.
    expect(JSON.stringify(first.model)).not.toContain(manager.userId);
    expect(JSON.stringify(first.model)).not.toMatch(/step_start|budget_stop|proposed_result/);
  }, 120_000);

  it("records a budget stop, says which limit, no longer offers Ask and keeps Continue; Continue then stores the investigator's result", async () => {
    const operationId = await createOnly("C04");
    expect(await offered(operationId)).toEqual([ASK, CONTINUE, CANCEL]);

    const first = await assist(operationId, { budgets: { ...BUDGETS, modelCalls: 1 } });
    expect(first).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "budget_model_calls", run: { recorded: true } } });
    expect(await runRows(operationId)).toEqual([expect.objectContaining({ status: "stopped_budget", steps: 1 })]);

    const page = pageOf(await runPage(operationId));
    expect(page.fields.run_status).toMatchObject({ v: "stopped_budget" });
    expect(textOf(page.fields.run_stop)).toBe(RUN_STOP_WORDS.budget_model_calls);
    expect(textOf(page.fields.run_next)).toBe(RUN_NEXT_STEP);
    expect(page.fields.result_source).toBeUndefined();
    // The page no longer offers what the database would refuse (the second try is 409 agent_run_exists).
    expect(await offered(operationId)).toEqual([CONTINUE, CANCEL]);
    expect(await askAvailable(operationId)).toBe(ASSIST_RUN_EXISTS_REASON);
    expect(await assist(operationId)).toMatchObject({ ok: false, failure: { status: 409, code: "agent_run_exists" } });

    // Continue stores the standard result, and the page says it is the investigator's, with the run as it stopped.
    expect(await step((ops) => continueInvestigation(ops, operationId))).toMatchObject({ ok: true, data: { outcome: "completed" } });
    const after = pageOf(await runPage(operationId));
    expect(after.fields.run_status).toMatchObject({ v: "stopped_budget" });
    expect(textOf(after.fields.result_source)).toBe(RESULT_SOURCE_WORDS.investigator);
    expect(after.fields.run_next).toBeUndefined();
    expect(await offered(operationId)).toEqual([]);
  }, 120_000);

  it("records an abort as an error that says the request was interrupted, and offers Continue", async () => {
    const operationId = await startCase("C01");
    const controller = new AbortController();
    const answer = await assist(operationId, {
      signal: controller.signal,
      beforeStep: (n) => {
        if (n === 2) controller.abort();
      },
    });
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "aborted", run: { recorded: true } } });
    expect((await runRows(operationId)).map((r) => r.status)).toEqual(["error"]);
    const page = pageOf(await runPage(operationId));
    expect(page.fields.run_status).toMatchObject({ v: "error" });
    expect(textOf(page.fields.run_stop)).toBe(RUN_STOP_WORDS.aborted);
    expect(await offered(operationId)).toEqual([CONTINUE, CANCEL]);
  }, 120_000);

  it("records a harness that threw as an error with no figures and no reason, and offers Continue", async () => {
    const operationId = await startCase("C01");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const throwing = () => ({ run: async () => { throw new Error("a defect in the harness"); } }) as Harness;
    const answer = await assist(operationId, { harness: throwing });
    expect(answer).toMatchObject({ ok: false, failure: { status: 500, code: "operations_assist_failed" }, investigationId: operationId });
    expect(await runRows(operationId)).toEqual([expect.objectContaining({ status: "error", steps: 0, tool_calls: 0, trace: [] })]);
    const page = pageOf(await runPage(operationId));
    expect(page.fields.run_status).toMatchObject({ v: "error" });
    expect(page.fields.run_stop).toBeUndefined();
    // Nothing of the failure's own text is stored or shown.
    expect(JSON.stringify(page.model)).not.toContain("a defect in the harness");
    expect(await offered(operationId)).toEqual([CONTINUE, CANCEL]);
  }, 120_000);

  it("names the investigation's ending, not a cancel, for a run another tab's Continue cut short, and the result as the investigator's", async () => {
    const operationId = await startCase("C01");
    // Another tab continues between the model's calls: the investigation completes, and the run's next gate says no.
    const answer = await assist(operationId, {
      beforeStep: async (n) => {
        if (n === 2) await step((ops) => continueInvestigation(ops, operationId));
      },
    });
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied", investigation: { status: "completed" } } });
    expect((await runRows(operationId)).map((r) => r.status)).toEqual(["stopped_cancel"]);
    const page = pageOf(await runPage(operationId));
    expect(page.fields.run_status).toMatchObject({ v: "stopped_cancel" });
    // The status is the closed "investigation ended"; the words do not say a person cancelled it.
    expect(textOf(page.fields.run_note)).toBe(RUN_STATUS_WORDS.stopped_cancel);
    expect(textOf(page.fields.run_note)).not.toMatch(/cancel/i);
    expect(textOf(page.fields.result_source)).toBe(RESULT_SOURCE_WORDS.investigator);
    expect(page.fields.run_next).toBeUndefined();
    expect((await operationRow(operationId)).status).toBe("completed");
  }, 120_000);

  it("shows a cancel in flight as the investigation ending, with no result source", async () => {
    const operationId = await startCase("C01");
    const answer = await assist(operationId, {
      beforeStep: async (n) => {
        if (n === 2) await step(async (ops) => must(await ops.cancelInvestigation(operationId)));
      },
    });
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied" } });
    const page = pageOf(await runPage(operationId));
    expect(page.fields.run_status).toMatchObject({ v: "stopped_cancel" });
    expect(page.fields.result_source).toBeUndefined();
    expect(await offered(operationId)).toEqual([]);
  }, 120_000);

  it("reads a reservation that never ended as in progress while it is young and as expired once it is stale, offering no second Ask", async () => {
    const operationId = await startCase("C04");
    await reserve(operationId);
    expect((await runRows(operationId)).map((r) => r.status)).toEqual(["running"]);
    const young = pageOf(await runPage(operationId));
    expect(young.fields.run_status).toMatchObject({ v: "running" });
    expect(textOf(young.fields.run_note)).toBe(RUN_STATUS_WORDS.running);
    expect(young.fields.run_next).toBeUndefined();
    // The row holds zeros until the run ends, and the page does not show them as what the run spent.
    for (const key of FIGURE_KEYS) expect(young.fields[key], key).toBeUndefined();
    expect(textOf(young.fields.run_figures)).toBe(RUN_FIGURES_NOT_RECORDED_WORDS);
    expect(await offered(operationId)).toEqual([CONTINUE, CANCEL]);

    // The same reservation 11 minutes on, still `running` in the table: the page reads it as expired.
    ageReservation(operationId);
    expect((await runRows(operationId)).map((r) => r.status)).toEqual(["running"]);
    const stale = pageOf(await runPage(operationId));
    expect(stale.fields.run_status).toMatchObject({ v: "expired" });
    expect(textOf(stale.fields.run_note)).toBe(RUN_STATUS_WORDS.expired);
    expect(textOf(stale.fields.run_next)).toBe(RUN_NEXT_STEP);
    for (const key of FIGURE_KEYS) expect(stale.fields[key], key).toBeUndefined();
    expect(textOf(stale.fields.run_figures)).toBe(RUN_FIGURES_NOT_RECORDED_WORDS);
    // An expired run still holds the investigation's one run: the page does not offer Ask and the database refuses it.
    expect(await offered(operationId)).toEqual([CONTINUE, CANCEL]);
    expect(await assist(operationId)).toMatchObject({ ok: false, failure: { status: 409, code: "agent_run_exists" } });
  }, 120_000);

  it("says a run still in flight on an investigation another tab ended was cut short, whichever way it ended", async () => {
    for (const ending of ["continue", "cancel"] as const) {
      const operationId = await startCase("C04");
      await reserve(operationId);
      if (ending === "continue") {
        expect(await step((ops) => continueInvestigation(ops, operationId))).toMatchObject({ ok: true, data: { outcome: "completed" } });
      } else {
        await step(async (ops) => must(await ops.cancelInvestigation(operationId)));
      }
      // The reservation is young and still `running` in the table: the page does not say the assistant is working.
      expect((await runRows(operationId)).map((r) => r.status)).toEqual(["running"]);
      const page = pageOf(await runPage(operationId));
      expect(page.fields.run_status, ending).toMatchObject({ v: "running" });
      // A cancelled investigation holds no result, so its run's proposal will not be stored; a completed one holds a result the
      // record cannot attribute, so the line says neither that a proposal will not be stored nor that nothing was written.
      expect(textOf(page.fields.run_note), ending).toBe(ending === "continue" ? COMPLETED_RUN_STATUS_WORDS.running : RUN_ENDED_WHILE_WORKING_WORDS);
      expect(page.fields.run_next, ending).toBeUndefined();
      expect(textOf(page.fields.run_figures), ending).toBe(RUN_FIGURES_NOT_RECORDED_WORDS);
      // Neither the assistant's nor the investigator's until the run reports its end.
      if (ending === "continue") expect(textOf(page.fields.result_source)).toBe(RESULT_SOURCE_WORDS.unknown);
      else expect(page.fields.result_source).toBeUndefined();
    }
  }, 120_000);

  it("does not say a stale run wrote no result, nor name a source, when the investigation completed beside it", async () => {
    const operationId = await startCase("C04");
    await reserve(operationId);
    expect(await step((ops) => continueInvestigation(ops, operationId))).toMatchObject({ ok: true, data: { outcome: "completed" } });
    ageReservation(operationId);
    const page = pageOf(await runPage(operationId));
    expect(page.fields.run_status).toMatchObject({ v: "expired" });
    expect(textOf(page.fields.run_note)).toBe(COMPLETED_RUN_STATUS_WORDS.expired);
    expect(textOf(page.fields.run_note)).not.toMatch(/wrote no result|will not be stored/);
    expect(textOf(page.fields.result_source)).toBe(RESULT_SOURCE_WORDS.unknown);
    expect(page.fields.run_next).toBeUndefined();
  }, 120_000);

  it("does not tell a person to ask the assistant while it is off, and Ask is not offered", async () => {
    const operationId = await startCase("C04");
    await setPlugin(ORG, ASSISTANT_PLUGIN_NAME, false);
    const page = pageOf(await runPage(operationId));
    expect(textOf(page.fields.run_next)).toBe(NO_RUN_ASSISTANT_OFF_NEXT_STEP);
    expect(await offered(operationId)).toEqual([CONTINUE, CANCEL]);
    // On again, the page says to ask and offers it.
    await setPlugin(ORG, ASSISTANT_PLUGIN_NAME, true);
    expect(textOf(pageOf(await runPage(operationId)).fields.run_next)).toBe(NO_RUN_NEXT_STEP);
    expect(await offered(operationId)).toEqual([ASK, CONTINUE, CANCEL]);
  }, 120_000);

  it("shows the figures of a run that ended, and the line about unrecorded figures for none", async () => {
    const operationId = await startCase("C04");
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    const page = pageOf(await runPage(operationId));
    for (const key of FIGURE_KEYS) expect(page.fields[key], key).toBeDefined();
    expect(page.fields.run_figures).toBeUndefined();
  }, 120_000);

  it("shows no run for an investigation the assistant was not asked about, and Ask is offered", async () => {
    const operationId = await startCase("C04");
    const page = pageOf(await runPage(operationId));
    expect(page.fields.run_status).toBeUndefined();
    expect(textOf(page.fields.run_next)).toBe(NO_RUN_NEXT_STEP);
    expect(await offered(operationId)).toEqual([ASK, CONTINUE, CANCEL]);
    expect(await askAvailable(operationId)).toBe(true);
  }, 120_000);
});

desc("the organization's cap of assisted runs in 24 hours", () => {
  /** `count` runs of the organization that the table holds, each on a cancelled operation of its own, started `ago` back. */
  function fillRuns(org: string, microgrid: string, count: number, ago: string, tag: string): void {
    const filled = runAsDatabaseOwner(
      `DO $fill$ BEGIN
         INSERT INTO public.operations (id, microgrid_id, org_id, window_date, window_tz, window_zone, status, ended_at)
           SELECT ('0c5b0000-0000-4000-9000-${tag}' || lpad(n::text, 10, '0'))::uuid, '${microgrid}', '${org}',
                  DATE '2026-01-01', 'Africa/Kampala', 'microgrid', 'cancelled'::public.operation_status, now()
             FROM generate_series(1, ${count}) AS n;
         INSERT INTO public.operation_agent_runs
             (operation_id, microgrid_id, org_id, harness_id, harness_version, model_config_id, status, started_at, ended_at)
           SELECT ('0c5b0000-0000-4000-9000-${tag}' || lpad(n::text, 10, '0'))::uuid, '${microgrid}', '${org}',
                  'h', '1.0', 'm', 'completed'::public.operation_agent_run_status, now() - interval '${ago}', now() - interval '${ago}' + interval '1 second'
             FROM generate_series(1, ${count}) AS n;
       END $fill$`
    );
    if (!filled.ok) throw new Error(`[run-history.db] fill failed: ${filled.output}`);
  }

  it("is counted as the database counts it, so the page shows the figure and offers Ask only while there is room", async () => {
    const operationId = await startCase("C04");
    fillRuns(ORG, microgridOf("C01"), ASSISTANT_RUN_CAP - 1, "2 hours", "a1");
    // Runs of another organization do not count, and runs more than 24 hours old no longer do.
    fillRuns(OTHER_ORG, OTHER_MICROGRID, 20, "1 hour", "b1");
    fillRuns(ORG, microgridOf("C14"), 30, "25 hours", "c1");

    const before = pageOf(await runPage(operationId));
    expect(textOf(before.fields.run_cap)).toBe(`${ASSISTANT_RUN_CAP - 1} of ${ASSISTANT_RUN_CAP}`);
    expect(await offered(operationId)).toEqual([ASK, CONTINUE, CANCEL]);
    expect(await askAvailable(operationId)).toBe(true);

    // The 50th run is the last one the database lets in.
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(textOf(pageOf(await runPage(operationId)).fields.run_cap)).toBe(`${ASSISTANT_RUN_CAP} of ${ASSISTANT_RUN_CAP}`);

    // Another investigation of the organization: the cap is spent, so the page does not offer Ask and says why.
    const spent = await startCase("C01");
    const page = pageOf(await runPage(spent));
    expect(page.fields.run_status).toBeUndefined();
    expect(textOf(page.fields.run_next)).toBe(RUN_CAP_SPENT_WORDS);
    expect(textOf(page.fields.run_cap)).toBe(`${ASSISTANT_RUN_CAP} of ${ASSISTANT_RUN_CAP}`);
    expect(await offered(spent)).toEqual([CONTINUE, CANCEL]);
    expect(await askAvailable(spent)).toBe(RUN_CAP_SPENT_WORDS);

    // And the database refuses a run over the limit, whatever the page offers, recording none for it.
    expect(await assist(spent)).toMatchObject({ ok: false, failure: { status: 409, code: "agent_run_cap_reached" }, investigationId: spent });
    expect(await runRows(spent)).toEqual([]);
    expect((await operationRow(spent)).status).toBe("running");

    // The other organization counts its own 20 and nothing of this one's: an investigation of its own, read as its manager, says
    // "20 of 50" (the repository's organization filter; its manager's RLS alone would hide this one's rows) and still offers Ask.
    // The page of this organization's investigation is not found by that manager.
    expect(await runPage(operationId, other, OTHER_ORG)).toMatchObject({ refused: 404 });
    const theirs = await createOtherOrgInvestigation();
    expect(textOf(pageOf(await runPage(theirs, other, OTHER_ORG)).fields.run_cap)).toBe(`20 of ${ASSISTANT_RUN_CAP}`);
    expect(await offered(theirs, other, OTHER_ORG)).toContain(ASK);

    // Continue still stores the standard result for the investigation that could not be asked.
    expect(await step((ops) => continueInvestigation(ops, spent))).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(textOf(pageOf(await runPage(spent)).fields.result_source)).toBe(RESULT_SOURCE_WORDS.investigator);
  }, 180_000);

  it("stops counting a run that started over 24 hours ago, and the page offers Ask again", async () => {
    const operationId = await startCase("C04");
    fillRuns(ORG, microgridOf("C01"), ASSISTANT_RUN_CAP, "25 hours", "d1");
    const old = pageOf(await runPage(operationId));
    expect(textOf(old.fields.run_cap)).toBe(`0 of ${ASSISTANT_RUN_CAP}`);
    expect(await offered(operationId)).toEqual([ASK, CONTINUE, CANCEL]);
    // Just inside the window they count.
    fillRuns(ORG, microgridOf("C01"), ASSISTANT_RUN_CAP, "23 hours 59 minutes", "d2");
    expect(textOf(pageOf(await runPage(operationId)).fields.run_cap)).toBe(`${ASSISTANT_RUN_CAP} of ${ASSISTANT_RUN_CAP}`);
    expect(await offered(operationId)).toEqual([CONTINUE, CANCEL]);
  }, 120_000);
});

desc("who reads the history", () => {
  it("shows another organization's manager nothing of an investigation or its run, and counts only their own organization's runs on their own page", async () => {
    const operationId = await startCase("C04");
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    // The other manager's request for it, under the organization the host would resolve for them, is not found.
    expect(await runPage(operationId, other, OTHER_ORG)).toMatchObject({ refused: 404 });
    // And their own organization's page counts only its own runs: it has none, whatever this organization's run counts.
    const theirs = await createOtherOrgInvestigation();
    expect(textOf(pageOf(await runPage(theirs, other, OTHER_ORG)).fields.run_cap)).toBe(`0 of ${ASSISTANT_RUN_CAP}`);
  }, 120_000);

  it("gives a tenant-only person and an assistant's token nothing of an investigation or its run", async () => {
    const operationId = await startCase("C04");
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    const microgrid = (await operationRow(operationId)).microgrid_id;
    // A person whose only role row is a tenant's has no access to the organization, so the reader refuses (the host answers 404 before it
    // gets here), and the table has no tenant policy to read through.
    expect(await runPage(operationId, tenant)).toMatchObject({ refused: 403 });
    // An assistant's token (mgm_agent) holds no grant on the table, so the read is refused and no model is built.
    const agent: TestUser = { ...manager, client: clientAs(await mintAgentJwt(manager.userId)) };
    const refused = await loadInvestigationRun(request(operationId, microgrid, agent));
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).not.toMatch(/run_status|Assistant run|scripted/);
    // The same for the table itself, through the database API.
    for (const [who, client] of [["tenant", tenant.client], ["agent", agent.client]] as const) {
      const direct = await client.from("operation_agent_runs").select("id").eq("operation_id", operationId);
      expect(direct.data ?? [], who).toEqual([]);
    }
    // The staff session reads it, so the refusals above are the policies', not a missing row.
    expect(pageOf(await runPage(operationId)).fields.run_status).toMatchObject({ v: "completed" });
  }, 120_000);

  it("still reads a stored run while the operations plugin is off, as the investigation is", async () => {
    const operationId = await startCase("C04");
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    await setPlugin(ORG, OPERATIONS_PLUGIN_NAME, false);
    const page = pageOf(await runPage(operationId));
    expect(page.fields.run_status).toMatchObject({ v: "completed" });
  }, 120_000);
});
