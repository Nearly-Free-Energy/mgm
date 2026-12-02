/**
 * The assisted step against the database (#133 A3-7): the echo double
 * (`assisted-helpers.ts`) over the real composer, capability and write
 * functions, with the person's own client. Each case's evidence is stored by a
 * start that stops after the capture (the case's capture handed to the
 * capability in place of its own `captureSiteDay`, as cases.db.test.ts does),
 * then the step proposes what the deterministic investigator would, reading it
 * back through the capability, and the database accepts or refuses it.
 *
 *   - a start that stops after its capture, then a stored result the database
 *     accepts, equal to the investigator's, for a subset of the 24 cases (each
 *     costs seconds here; the echo double's proposal for all 24 is checked
 *     without a database in assisted-step.test.ts, and the database accepting
 *     the investigator's result for all 24 is cases.db.test.ts);
 *   - what the database refuses (an unresolved citation, the outcome rule) and
 *     what the harness refuses before it (a category outside the list) leave
 *     the operation running with its one record and no result, and a well-formed
 *     result of the wrong category that cites a real item is stored: the
 *     database vouches for form and citations (ADR-009 decision 1);
 *   - cancel: before the write leaves it cancelled with no result, whether the
 *     cancel lands between model calls or during one;
 *   - the gate before every model call: the assistant plugin or the operations
 *     plugin turned off, or the person's role removed, during a run stops the
 *     next model call (the model is not asked again); before a run they refuse
 *     it, with nothing captured;
 *   - two steps at once make one record, one run and one result; a step that
 *     stopped before its write is not taken again (the operation's one run is
 *     spent, ADR-009 decision 6): the person continues it, which stores the
 *     deterministic result without a second record;
 *   - the run record (A3-8): one row per assisted step that reached the model,
 *     reserved before the first call and ended with the figures whatever the
 *     outcome (completed, a budget, a cancel, an error), read back with the
 *     service client;
 *   - plain start and continue work with the assistant plugin off;
 *   - the installation's registered double reaches no model; given a reader
 *     that refuses, it leaves the operation running (the route's own reader is
 *     tested in the route's database test).
 *
 * Requires a running local Supabase (same harness as rls.test.ts);
 * `SKIP_RLS_TESTS=1` skips it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  LOCAL_SUPABASE_URL,
  mintServiceRoleJwt,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, CASE_VARIANTS, type CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import { MeteringCapability } from "@/lib/metering/capability";
import { ASSISTANT_PLUGIN_NAME, OPERATIONS_PLUGIN_NAME, OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { assistedStep } from "../assisted-compose";
import { currentAssistedRun, assistedRunFrom, type AssistedRun } from "../assisted-model";
import { assistStepDigest } from "../surface/assist-notice";
import { ModelCredential } from "@/lib/assistant/model/credential";
import { ModelProviderRegistry } from "@/lib/assistant/model/providers";
import { createMessagesPort } from "@/lib/assistant-models/anthropic-messages";
import { failure, fakeFetch, fixture, json } from "@/lib/assistant-models/__tests__/adapter-helpers";
import type { TraceEvent } from "@/lib/assistant/harness/trace";
import { traceStoredBytes, type AssistedStepResult } from "../assisted-step";
import { composeOperations } from "../compose";
import { investigate } from "../investigator";
import { captureAllCases, type CapturedCase } from "../investigator/__tests__/case-evidence";
import type { OperationsCapabilityContract, OperationsResult } from "../repository";
import { siteDayResultSchema } from "../site-day-result";
import { continueAttemptKey, continueInvestigation, startInvestigation } from "../start";
import { registeredHarness } from "../assisted-wiring";
import { BUDGETS, echoHarness, readsFrom, type EchoOptions } from "./assisted-helpers";

const ORG = "0c5b0000-0000-4000-8000-0000000000a7";
const COMMUNITY = "0c5b0000-0000-4000-8001-0000000000a7";
const microgridOf = (id: CaseId) => `0c5b0000-0000-4000-8002-0000000007${id.slice(1)}`;

const STAMP = Date.now();
const EMAIL = { manager: `assist-db-mgr-${STAMP}@test.local`, revokee: `assist-db-rev-${STAMP}@test.local` };

let manager: TestUser;
let revokee: TestUser;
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
  await cleanupTestData({ orgIds: [ORG], userEmails: Object.values(EMAIL) });

  const svc = await serviceClient();
  const insert = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { error } = await svc.from(table).insert(rows as never);
    if (error) throw new Error(`[assisted.db] ${table}: ${error.message}`);
  };
  await insert("organizations", { id: ORG, name: "Assisted DB Org" });
  await insert("communities", { id: COMMUNITY, org_id: ORG, name: "Community" });
  await insert(
    "microgrids",
    CASES.map((c) => ({
      id: microgridOf(c.id),
      community_id: COMMUNITY,
      name: `Case ${c.id}`,
      currency: "UGX",
      timezone: CASE_VARIANTS[c.microgrid].zone,
    }))
  );
  await setPlugin(OPERATIONS_PLUGIN_NAME, true);
  await setPlugin(ASSISTANT_PLUGIN_NAME, true);
  manager = await createTestUser({ email: EMAIL.manager, role: "org_manager", scopeId: ORG });
  revokee = await createTestUser({ email: EMAIL.revokee, role: "org_manager", scopeId: ORG });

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
  await cleanupTestData({ orgIds: [ORG], userEmails: Object.values(EMAIL) });
}, 120_000);

afterEach(async () => {
  if (shouldSkip()) return;
  vi.restoreAllMocks();
  await setPlugin(OPERATIONS_PLUGIN_NAME, true);
  await setPlugin(ASSISTANT_PLUGIN_NAME, true);
  // Written as the owner, as start.db.test.ts does: it is test cleanup, not a path.
  // The CLI is a process that can fail once for no reason of the test's, so try a few times.
  let last = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const cleared = runAsDatabaseOwner(`DELETE FROM public.operations WHERE org_id = '${ORG}'`);
    if (cleared.ok) return;
    last = cleared.output;
  }
  throw new Error(`[assisted.db] cleanup failed: ${last}`);
}, 120_000);

async function setPlugin(plugin: string, enabled: boolean): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: plugin, version: OPERATIONS_PLUGIN_VERSION, enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[assisted.db] mgm_plugins: ${error.message}`);
}

/** What the tables hold, read with the service client: a read, with no CLI process to spawn and fail. */
async function operationRow(id: string) {
  const svc = await serviceClient();
  const { data, error } = await svc.from("operations").select("status, failure_code, result, microgrid_id").eq("id", id).single();
  if (error) throw new Error(`[assisted.db] operations: ${error.message}`);
  return data as { status: string; failure_code: string | null; result: unknown; microgrid_id: string };
}
/** The assistant's run records of an investigation (at most one), figures and trace included. */
async function runRows(id: string) {
  const svc = await serviceClient();
  const { data, error } = await svc
    .from("operation_agent_runs")
    .select("status, steps, tool_calls, harness_id, harness_version, model_config_id, input_tokens, output_tokens, cost_micro, ended_at, trace")
    .eq("operation_id", id);
  if (error) throw new Error(`[assisted.db] operation_agent_runs: ${error.message}`);
  return data as {
    status: string;
    steps: number;
    tool_calls: number;
    harness_id: string;
    harness_version: string;
    model_config_id: string;
    input_tokens: number;
    output_tokens: number;
    cost_micro: number;
    ended_at: string | null;
    trace: { kind: string }[];
  }[];
}
async function evidenceRows(id: string) {
  const svc = await serviceClient();
  const { data, error } = await svc.from("operation_evidence").select("id, attempt_key").eq("operation_id", id).order("captured_at");
  if (error) throw new Error(`[assisted.db] operation_evidence: ${error.message}`);
  return data as { id: string; attempt_key: string }[];
}

/** One request: compose with the person's client, run `fn`, dispose. */
async function step<T>(fn: (ops: OperationsCapabilityContract) => Promise<T>, user: TestUser = manager): Promise<T> {
  const composed = await composeOperations({ supabase: user.client, organizationId: ORG });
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

/** A running investigation that holds nothing: created, never captured. */
async function createOnly(id: CaseId): Promise<string> {
  return (await step(async (ops) => must(await ops.createInvestigation({ microgrid_id: microgridOf(id), date: cases[id].c.date })))).id;
}

const NO_READS = { read: async () => ({ ok: false as const, code: "not_listed" as const }) };

/** The confirmation the host sends with the step it showed: the digest of the step for this organization and investigation. */
async function confirmationFor(operationId: string, run?: AssistedRun) {
  return { digest: assistStepDigest({ run: run ?? (await currentAssistedRun()), organizationId: ORG, operationId }), acknowledged: [] as string[] };
}

/** One request of the route's shape: compose, then the assistant's gate and the step, then dispose. */
async function assist(
  operationId: string,
  options: EchoOptions & { user?: TestUser; budgets?: typeof BUDGETS; registered?: boolean } = {}
): Promise<AssistedStepResult> {
  const user = options.user ?? manager;
  const composed = await composeOperations({ supabase: user.client, organizationId: ORG });
  if (!composed.ok) return { ok: false, failure: composed, investigationId: null };
  try {
    return await assistedStep({
      supabase: user.client,
      organizationId: ORG,
      operations: composed.data.operations,
      operationId,
      microgridId: (await operationRow(operationId)).microgrid_id,
      reads: NO_READS,
      harness: options.registered ? registeredHarness : echoHarness(options),
      budgets: options.budgets ?? BUDGETS,
      // The step's digest, as the host sends it with the confirmation (#411).
      confirmation: await confirmationFor(operationId),
    });
  } finally {
    await composed.data.dispose();
  }
}

const desc = describe.skipIf(shouldSkip());

/** A clear day and a refused read; the other cases' stored result is cases.db.test.ts's, and each case here costs seconds. */
const SUBSET: CaseId[] = ["C01", "C14"];

desc("a start that stops after its capture, then the assisted step with the echo double", () => {
  it.each(SUBSET)("%s: the database accepts the investigator's result, which is stored", async (id) => {
    const operationId = await startCase(id);
    // The start wrote no result: it is running with its one record.
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
    expect(await evidenceRows(operationId)).toHaveLength(1);

    const answer = await assist(operationId);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "completed", investigation: { id: operationId, status: "completed" } } });

    const stored = await operationRow(operationId);
    expect(stored).toMatchObject({ status: "completed", failure_code: null });
    expect(siteDayResultSchema.safeParse(stored.result).success).toBe(true);
    // The investigator's own result for the record the database holds, citing it.
    // (jsonb does not keep key order, so the documents are compared as values.)
    const [record] = await evidenceRows(operationId);
    const expected = JSON.stringify(investigate(cases[id].records)).replaceAll(cases[id].records[0].id, record.id);
    expect(stored.result).toEqual(JSON.parse(expected));

    // The run is recorded: one row, ended as completed, with its counts and a closed trace.
    const runs = await runRows(operationId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "completed", steps: 3, tool_calls: 2, harness_id: "scripted", model_config_id: "scripted-echo" });
    expect(runs[0].ended_at).not.toBeNull();
    expect(runs[0].trace.map((event) => event.kind)).toEqual(["step_start", "tool_call", "step_start", "tool_call", "step_start", "proposed_result"]);
  }, 120_000);
});

desc("a proposal the step cannot store", () => {
  it("is refused by the database for an unresolved citation and for the outcome rule, and leaves the operation running with its record", async () => {
    const operationId = await startCase("C17");
    const [record] = await evidenceRows(operationId);
    const refused = await assist(operationId, {
      alter: (proposal) => {
        const result = JSON.parse(JSON.stringify(proposal));
        result.findings[0].cites = [`${record.id}#/items/nope`];
        return result;
      },
    });
    expect(refused).toMatchObject({
      ok: true,
      data: { outcome: "stopped", reason: "proposal_refused", refusal: "result_citation_invalid", investigation: { status: "running" } },
    });
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
    expect(await evidenceRows(operationId)).toHaveLength(1);

    // The outcome rule: the schema accepts a limited outcome with nothing limiting it, the database does not.
    const answered = await startCase("C04");
    const limited = await assist(answered, { alter: (proposal) => ({ ...(proposal as object), outcome: "evidence_limited" }) });
    expect(limited).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "proposal_refused", refusal: "result_shape_invalid" } });
    expect(await operationRow(answered)).toMatchObject({ status: "running", result: null });

    // The run is recorded as an error, and spent: the assistant is not asked again (agent_run_exists). A refused
    // proposal costs the run, not the investigation: Continue stores the investigator's result from the record.
    expect((await runRows(operationId)).map((run) => run.status)).toEqual(["error"]);
    expect(await assist(operationId)).toMatchObject({ ok: false, failure: { status: 409, code: "agent_run_exists" }, investigationId: operationId });
    expect(await step((ops) => continueInvestigation(ops, operationId))).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(await operationRow(operationId)).toMatchObject({ status: "completed" });
    expect(await evidenceRows(operationId)).toHaveLength(1);
  }, 120_000);

  it("is refused before the write when it is not a result of the schema (a category outside the list), and nothing is written", async () => {
    const operationId = await startCase("C17");
    const answer = await assist(operationId, {
      alter: (proposal) => {
        const result = JSON.parse(JSON.stringify(proposal));
        result.findings[0].cat = "weather";
        result.hypotheses = [];
        return result;
      },
    });
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "proposal_invalid", refusal: null, investigation: { status: "running" } } });
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
  }, 120_000);

  it("stores a well-formed result of the wrong category that cites a real item: the database checks form and citations, not correctness", async () => {
    const operationId = await startCase("C04");
    const [record] = await evidenceRows(operationId);
    const wrong = {
      schema: "site-day-result/1",
      outcome: "answered",
      escalateTo: null,
      findings: [{ cat: "no_data", cites: [`${record.id}#/items/summary`] }],
      hypotheses: [],
      unavailable: [],
    };
    expect(await assist(operationId, { alter: () => wrong })).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(await operationRow(operationId)).toMatchObject({ status: "completed", result: wrong });
  }, 120_000);
});

desc("cancel", () => {
  const cancelNow = (operationId: string) => step(async (ops) => must(await ops.cancelInvestigation(operationId)));

  it("during the model's last call: the proposal is not written, and the operation stays cancelled with no result", async () => {
    const operationId = await startCase("C01");
    const answer = await assist(operationId, { beforeStep: async (n) => { if (n === 3) await cancelNow(operationId); } });
    expect(answer).toMatchObject({ ok: false, failure: { status: 409, code: "operation_not_running" }, investigationId: null });
    expect(await operationRow(operationId)).toMatchObject({ status: "cancelled", result: null });
    // The run that was in flight is recorded as stopped by the cancel: finish does not need a running operation.
    expect((await runRows(operationId)).map((run) => run.status)).toEqual(["stopped_cancel"]);
  }, 120_000);

  it("between model calls: the next call is not made", async () => {
    const operationId = await startCase("C01");
    const asked: number[] = [];
    const answer = await assist(operationId, {
      beforeStep: async (n) => {
        asked.push(n);
        if (n === 1) await cancelNow(operationId);
      },
    });
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied", investigation: { status: "cancelled" } } });
    expect(asked).toEqual([1]);
    expect(await operationRow(operationId)).toMatchObject({ status: "cancelled", result: null });
    expect((await runRows(operationId)).map((run) => run.status)).toEqual(["stopped_cancel"]);

    // Once cancelled, a new request is refused, with no run reserved for it.
    const again = await startCase("C14");
    await cancelNow(again);
    expect(await assist(again)).toMatchObject({ ok: false, failure: { status: 409, code: "operation_not_running" }, investigationId: null });
    expect(await runRows(again)).toEqual([]);
  }, 120_000);
});

desc("the gate, asked before every model call", () => {
  /** The steps the model was asked, and the answer, with `change` run before the model's step `at`. */
  async function interrupted(change: () => Promise<void>, at = 2) {
    const operationId = await startCase("C01");
    const asked: number[] = [];
    const answer = await assist(operationId, {
      beforeStep: async (n) => {
        asked.push(n);
        if (n === at) await change();
      },
    });
    return { operationId, asked, answer };
  }

  it("stops the next call when the assistant plugin is turned off during the run", async () => {
    const { operationId, asked, answer } = await interrupted(() => setPlugin(ASSISTANT_PLUGIN_NAME, false));
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied", investigation: { status: "running" } } });
    // The model answered steps 1 and 2; the third call was not made.
    expect(asked).toEqual([1, 2]);
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
    // The run's end asks the operations plugin only, which is on: the run is recorded as an error.
    expect(answer).toMatchObject({ data: { run: { recorded: true } } });
    expect((await runRows(operationId)).map((run) => run.status)).toEqual(["error"]);
  }, 120_000);

  it("stores nothing when the assistant plugin is turned off during the model's last call", async () => {
    // The model's third call was already asked and finishes; the write is still refused.
    const { operationId, asked, answer } = await interrupted(() => setPlugin(ASSISTANT_PLUGIN_NAME, false), 3);
    expect(asked).toEqual([1, 2, 3]);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied", investigation: { status: "running" } } });
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
  }, 120_000);

  it("stops the next call when the operations plugin is turned off during the run", async () => {
    const { operationId, asked, answer } = await interrupted(() => setPlugin(OPERATIONS_PLUGIN_NAME, false));
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied" } });
    expect(asked).toEqual([1, 2]);
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
    // The run's end is refused while the operations plugin is off (the migration's item 8): the reservation stays
    // `running` and expires by itself, and the answer says it was not recorded.
    expect(answer).toMatchObject({ data: { run: { recorded: false } } });
    expect((await runRows(operationId)).map((run) => run.status)).toEqual(["running"]);
  }, 120_000);

  it("stops the next call when the person's access is removed during the run, and gives it back after", async () => {
    const svc = await serviceClient();
    const operationId = await startCase("C01");
    const asked: number[] = [];
    try {
      const answer = await assist(operationId, {
        user: revokee,
        beforeStep: async (n) => {
          asked.push(n);
          if (n === 2) {
            const { error } = await svc.from("user_roles").delete().eq("user_id", revokee.userId);
            if (error) throw new Error(error.message);
          }
        },
      });
      // The step cannot read the investigation any more (the table's policy hides it), so it answers that, naming the investigation: still running.
      expect(answer).toMatchObject({ ok: false, failure: { status: 404, code: "operations_not_found" }, investigationId: operationId });
      expect(asked).toEqual([1, 2]);
    } finally {
      const { error } = await svc.from("user_roles").insert({ user_id: revokee.userId, role: "org_manager", scope_type: "org", scope_id: ORG });
      if (error) throw new Error(error.message);
    }
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
  }, 120_000);

  it("refuses a step before anything is captured when access is gone (403) or a plugin is off (409)", async () => {
    const empty = await createOnly("C01");
    // A person with no role in the organization.
    const stranger = await createTestUser({ email: `assist-db-str-${STAMP}@test.local`, role: null });
    try {
      expect(await assist(empty, { user: stranger })).toMatchObject({ ok: false, failure: { status: 403, code: "operations_forbidden" }, investigationId: null });
    } finally {
      await cleanupTestData({ orgIds: [], userEmails: [`assist-db-str-${STAMP}@test.local`] });
    }
    await setPlugin(OPERATIONS_PLUGIN_NAME, false);
    expect(await assist(empty)).toMatchObject({ ok: false, failure: { status: 409, code: "operations_disabled" }, investigationId: null });
    await setPlugin(OPERATIONS_PLUGIN_NAME, true);
    await setPlugin(ASSISTANT_PLUGIN_NAME, false);
    expect(await assist(empty)).toMatchObject({ ok: false, failure: { status: 409, code: "assistant_disabled" }, investigationId: null });
    expect(await evidenceRows(empty)).toEqual([]);
    expect(await operationRow(empty)).toMatchObject({ status: "running", result: null });
  }, 120_000);

  it("blocks the step with the assistant plugin off while a plain start and a continue still work", async () => {
    await setPlugin(ASSISTANT_PLUGIN_NAME, false);
    const stalled = await createOnly("C04");
    expect(await assist(stalled)).toMatchObject({ ok: false, failure: { code: "assistant_disabled" } });
    expect(await evidenceRows(stalled)).toEqual([]);

    // Plain continue captures and writes the investigator's result.
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValueOnce(cases.C04.capture);
    const continued = await step((ops) => continueInvestigation(ops, stalled));
    expect(continued).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(await operationRow(stalled)).toMatchObject({ status: "completed" });

    // Plain start, in full.
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValueOnce(cases.C01.capture);
    const started = await step((ops) => startInvestigation(ops, { microgrid_id: microgridOf("C01"), date: cases.C01.c.date }));
    expect(started).toMatchObject({ ok: true, data: { outcome: "completed" } });
  }, 120_000);
});

desc("repeated and overlapping steps", () => {
  it("makes one record, one run and one result when two steps start together on an investigation that holds nothing", async () => {
    const operationId = await createOnly("C04");
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValue(cases.C04.capture);
    const answers = await Promise.all([assist(operationId), assist(operationId)]);
    const completed = answers.filter((a) => a.ok && a.data.outcome === "completed");
    expect(completed).toHaveLength(1);
    // The other is refused by the database: its reservation (`agent_run_exists`), or the investigation having ended.
    const other = answers.find((a) => !(a.ok && a.data.outcome === "completed"))!;
    expect(!other.ok && ["agent_run_exists", "operation_not_running"].includes(other.failure.code)).toBe(true);
    expect(await operationRow(operationId)).toMatchObject({ status: "completed" });
    // One record, under the continue key, and one run.
    expect((await evidenceRows(operationId)).map((r) => r.attempt_key)).toEqual([continueAttemptKey(operationId)]);
    expect((await runRows(operationId)).map((run) => run.status)).toEqual(["completed"]);
  }, 120_000);

  it("two requests at once on an investigation that already holds its record make one run and one result", async () => {
    const operationId = await startCase("C04");
    const answers = await Promise.all([assist(operationId), assist(operationId)]);
    expect(answers.filter((a) => a.ok && a.data.outcome === "completed")).toHaveLength(1);
    const other = answers.find((a) => !(a.ok && a.data.outcome === "completed"))!;
    expect(!other.ok && ["agent_run_exists", "operation_not_running"].includes(other.failure.code)).toBe(true);
    expect(await runRows(operationId)).toHaveLength(1);
    expect(await evidenceRows(operationId)).toHaveLength(1);
  }, 120_000);

  it("does not take a stopped step again (the one run is spent), and Continue finishes it without a second record", async () => {
    const operationId = await createOnly("C04");
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValue(cases.C04.capture);
    // A cap of one model call: captured, then stopped before the proposal.
    const first = await assist(operationId, { budgets: { ...BUDGETS, modelCalls: 1 } });
    expect(first).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "budget_model_calls", investigation: { status: "running" }, run: { recorded: true } } });
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
    expect(await evidenceRows(operationId)).toHaveLength(1);
    expect(await runRows(operationId)).toEqual([expect.objectContaining({ status: "stopped_budget", steps: 1 })]);

    // The assistant is not asked again; the person's remedies are Continue and Cancel.
    expect(await assist(operationId)).toMatchObject({ ok: false, failure: { status: 409, code: "agent_run_exists" }, investigationId: operationId });
    expect(await step((ops) => continueInvestigation(ops, operationId))).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(await evidenceRows(operationId)).toHaveLength(1);
    expect(MeteringCapability.prototype.captureSiteDay).toHaveBeenCalledTimes(1);
    expect(await runRows(operationId)).toHaveLength(1);
  }, 120_000);

  it("refuses a step on an investigation that has ended, and reserves no run for it", async () => {
    const operationId = await startCase("C04");
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    const again = await assist(operationId);
    expect(again).toMatchObject({ ok: false, failure: { status: 409, code: "operation_not_running" }, investigationId: null });
    expect(await runRows(operationId)).toHaveLength(1);
  }, 120_000);

  it("reserves no run when the capture ends the investigation or the day is not over", async () => {
    const operationId = await createOnly("C14");
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValueOnce({ outcome: "access_refused", status: 403 } as never);
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "failed", investigation: { status: "failed", failureCode: "access_refused" } } });
    expect(await runRows(operationId)).toEqual([]);
  }, 120_000);
});

desc("the stored trace's size", () => {
  it("is measured as the database measures it: the step's byte count equals octet_length of the jsonb text", () => {
    const pointer = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}#/items/meter_readings/d`;
    const trace: TraceEvent[] = [
      { kind: "step_start", step: 1 },
      { kind: "tool_call", step: 1, tool: "read_investigation", evidence: Array.from({ length: 30 }, (_, n) => pointer(n)) },
      { kind: "tool_call", step: 2, tool: "investigate_stored", evidence: [] },
      { kind: "tool_refused", step: 2, reason: "unknown_tool" },
      { kind: "budget_stop", step: 3, budget: "tool_calls" },
    ];
    for (const value of [[], trace.slice(0, 1), trace]) {
      const json = JSON.stringify(value);
      const answer = runAsDatabaseOwner(`SELECT octet_length('${json}'::jsonb::text) AS n`);
      expect(answer.ok).toBe(true);
      expect((JSON.parse(answer.stdout) as { n: number }[])[0].n).toBe(traceStoredBytes(value));
    }
  });
});

desc("the installation's registered double", () => {
  it("reaches no model; given a reader that refuses, a step stops at its first read and leaves the operation running", async () => {
    const operationId = await startCase("C01");
    const answer = await assist(operationId, { registered: true });
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "read_refused", investigation: { status: "running" } } });
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
    // A read that was refused is an error of the run, not a limit.
    expect(await runRows(operationId)).toEqual([expect.objectContaining({ status: "error", tool_calls: 1 })]);
  }, 120_000);
});

desc("the model provider's harness, over the Messages adapter and a fake fetch, against the database", () => {
  const MODEL = "claude-sonnet-5-5";

  /** A request of the route's shape with the provider's harness built from a registry whose port is the adapter over recorded replies. */
  async function onProvider(operationId: string, replies: Response[]) {
    const net = fakeFetch(replies);
    const registry = new ModelProviderRegistry();
    registry.register({
      name: "anthropic",
      host: "api.anthropic.com",
      model: MODEL,
      identity: { harnessId: "messages-loop", harnessVersion: "1.p2", modelConfigId: `${MODEL}:c1` },
      create: (options) =>
        createMessagesPort({ credential: new ModelCredential("sk-synthetic-db-key-0123456789"), options, fetch: net.fetch, sleep: async () => {}, report: () => {} }),
    });
    const run = assistedRunFrom(registry);
    const composed = await composeOperations({ supabase: manager.client, organizationId: ORG });
    if (!composed.ok) throw new Error(`composeOperations: ${composed.status} ${composed.code}`);
    try {
      const answer = await assistedStep({
        supabase: manager.client,
        organizationId: ORG,
        operations: composed.data.operations,
        operationId,
        microgridId: (await operationRow(operationId)).microgrid_id,
        reads: readsFrom(composed.data.operations),
        run,
        confirmation: await confirmationFor(operationId, run),
      });
      return { answer, requests: net.calls };
    } finally {
      await composed.data.dispose();
    }
  }

  const replies = (text: string) => [
    json(fixture("reply-read.json")),
    json(fixture("reply-calc.json")),
    json(fixture("reply-final.json", { RESULT: text })),
  ];

  it("stores the model's proposal when the database accepts it, and records the run under the model's identity with its own figures", async () => {
    const operationId = await startCase("C17");
    const [record] = await evidenceRows(operationId);
    const text = JSON.stringify(investigate(cases.C17.records)).replaceAll(cases.C17.records[0].id, record.id);
    const { answer, requests } = await onProvider(operationId, replies(text));
    expect(answer).toMatchObject({ ok: true, data: { outcome: "completed", investigation: { status: "completed" } } });
    expect(requests).toHaveLength(3);
    const stored = await operationRow(operationId);
    expect(stored.result).toEqual(JSON.parse(text));
    // The database's own checks of the run record's tokens accepted the identity, and the figures are the replies' usage.
    const runs = await runRows(operationId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: "completed",
      steps: 3,
      tool_calls: 2,
      harness_id: "messages-loop",
      harness_version: "1.p2",
      model_config_id: `${MODEL}:c1`,
      input_tokens: 2100 + 9800 + 10400,
      output_tokens: 180 + 90 + 420,
      cost_micro: 51_500,
    });
    expect(runs[0].trace.map((event) => event.kind)).toEqual(["step_start", "tool_call", "step_start", "tool_call", "step_start", "proposed_result"]);
  }, 120_000);

  it("leaves the operation running when the database refuses a citation that does not resolve, recording the run as an error, so Continue and Cancel remain", async () => {
    const operationId = await startCase("C17");
    const [record] = await evidenceRows(operationId);
    const unresolved = JSON.parse(JSON.stringify(investigate(cases.C17.records)).replaceAll(cases.C17.records[0].id, record.id));
    unresolved.findings[0].cites = [`${record.id}#/items/nope`];
    const { answer } = await onProvider(operationId, replies(JSON.stringify(unresolved)));
    expect(answer).toMatchObject({
      ok: true,
      data: { outcome: "stopped", reason: "proposal_refused", refusal: "result_citation_invalid", investigation: { status: "running" } },
    });
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
    expect((await runRows(operationId)).map((row) => ({ status: row.status, model: row.model_config_id }))).toEqual([{ status: "error", model: `${MODEL}:c1` }]);
    // The person's way out: Continue stores the deterministic result from the one record.
    expect(await step((ops) => continueInvestigation(ops, operationId))).toMatchObject({ ok: true, data: { outcome: "completed" } });
  }, 120_000);

  it("stops on a provider that keeps answering 429, leaving the operation running and the run recorded as an error with nothing spent", async () => {
    const operationId = await startCase("C04");
    const { answer } = await onProvider(operationId, [failure(429, "error-429.json"), failure(429, "error-429.json"), failure(429, "error-429.json")]);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "adapter_failed", investigation: { status: "running" } } });
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
    const [row] = await runRows(operationId);
    expect(row).toMatchObject({ status: "error", steps: 1, tool_calls: 0, input_tokens: 0, output_tokens: 0, cost_micro: 0 });
  }, 120_000);
});
