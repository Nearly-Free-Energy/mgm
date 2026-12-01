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
 *   - two steps at once make one record and one result; a step that stopped
 *     before its write is taken again without a second record;
 *   - plain start and continue work with the assistant plugin off;
 *   - the installation's registered double reaches no model and leaves the
 *     operation running.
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
import { composeAssistedStep } from "../assisted-compose";
import type { AssistedStepResult } from "../assisted-step";
import { composeOperations } from "../compose";
import { investigate } from "../investigator";
import { captureAllCases, type CapturedCase } from "../investigator/__tests__/case-evidence";
import type { OperationsCapabilityContract, OperationsResult } from "../repository";
import { siteDayResultSchema } from "../site-day-result";
import { continueAttemptKey, continueInvestigation, startInvestigation } from "../start";
import { BUDGETS, echoHarness, type EchoOptions } from "./assisted-helpers";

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
  const { data, error } = await svc.from("operations").select("status, failure_code, result").eq("id", id).single();
  if (error) throw new Error(`[assisted.db] operations: ${error.message}`);
  return data as { status: string; failure_code: string | null; result: unknown };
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

const assist = (operationId: string, options: EchoOptions & { user?: TestUser; budgets?: typeof BUDGETS } = {}): Promise<AssistedStepResult> =>
  composeAssistedStep({
    supabase: (options.user ?? manager).client,
    organizationId: ORG,
    operationId,
    harness: echoHarness(options),
    budgets: options.budgets ?? BUDGETS,
  });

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

    // A refused proposal costs a step, not the investigation: the next one, with the real proposal, completes it.
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "completed" } });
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
  it("makes one record and one result when two steps start together on an investigation that holds nothing", async () => {
    const operationId = await createOnly("C04");
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValue(cases.C04.capture);
    const answers = await Promise.all([assist(operationId), assist(operationId)]);
    const completed = answers.filter((a) => a.ok && a.data.outcome === "completed");
    expect(completed).toHaveLength(1);
    // The other finds it ended: refused as not running, or stopped by the next gate.
    const other = answers.find((a) => !(a.ok && a.data.outcome === "completed"))!;
    expect(
      (!other.ok && other.failure.code === "operation_not_running") || (other.ok && other.data.outcome === "stopped" && other.data.reason === "gate_denied")
    ).toBe(true);
    expect(await operationRow(operationId)).toMatchObject({ status: "completed" });
    // One record, under the continue key.
    expect((await evidenceRows(operationId)).map((r) => r.attempt_key)).toEqual([continueAttemptKey(operationId)]);
  }, 120_000);

  it("takes a stopped step again without a second record, and finishes it", async () => {
    const operationId = await createOnly("C04");
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValue(cases.C04.capture);
    // A cap of one model call: captured, then stopped before the proposal.
    const first = await assist(operationId, { budgets: { ...BUDGETS, modelCalls: 1 } });
    expect(first).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "budget_model_calls", investigation: { status: "running" } } });
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
    expect(await evidenceRows(operationId)).toHaveLength(1);
    const second = await assist(operationId);
    expect(second).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(await evidenceRows(operationId)).toHaveLength(1);
    expect(MeteringCapability.prototype.captureSiteDay).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("refuses a step on an investigation that has ended", async () => {
    const operationId = await startCase("C04");
    expect(await assist(operationId)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    const again = await assist(operationId);
    expect(again).toMatchObject({ ok: false, failure: { status: 409, code: "operation_not_running" }, investigationId: null });
  }, 120_000);
});

desc("the installation's registered double", () => {
  it("reaches no model and cannot read anything: a step stops at its first read, which is refused, and leaves the operation running", async () => {
    const operationId = await startCase("C01");
    const answer = await composeAssistedStep({ supabase: manager.client, organizationId: ORG, operationId });
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "read_refused", investigation: { status: "running" } } });
    expect(await operationRow(operationId)).toMatchObject({ status: "running", result: null });
  }, 120_000);
});
