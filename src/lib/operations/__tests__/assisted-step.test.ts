/**
 * The assisted step (#133 A3-7) over a fake capability: its order, what each
 * stop leaves behind and what is never called. The real steps against a
 * database, for every case, are in assisted-step.db.test.ts.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import * as path from "node:path";
import { CALCULATIONS } from "@/lib/assistant/harness/calculations";
import { createHarness } from "@/lib/assistant/harness/runner";
import type { GateCheck, Harness, ReadPort } from "@/lib/assistant/harness/ports";
import type { TraceEvent } from "@/lib/assistant/harness/trace";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import type { SiteDayEvidence } from "@/lib/metering/site-day-evidence";
import { CASES } from "@/lib/metering/__tests__/investigation-cases.pins";
import { siteDayResultSchema } from "../site-day-result";
import { captureAllCases } from "../investigator/__tests__/case-evidence";
import { investigate } from "../investigator";
import { fitTrace, runAssistedStep, traceStoredBytes, type AssistedStepDeps } from "../assisted-step";
import { ASSISTED_RUN_DESTINATION } from "../surface/assist-notice";
import { REGISTERED_BUDGETS, REGISTERED_HARNESS_KINDS, REGISTERED_RUN_IDENTITY, registeredHarness } from "../assisted-wiring";
import { operationsFailure, type OperationsCapabilityContract } from "../repository";
import { continueAttemptKey, startInvestigation } from "../start";
import type { Investigation, InvestigationDetail, InvestigationEvidence } from "../types";
import { BUDGETS, echoHarness, evidenceRows, readsFrom, testRegistry } from "./assisted-helpers";
import { ModelCredential } from "@/lib/assistant/model/credential";
import { ModelProviderRegistry } from "@/lib/assistant/model/providers";
import { PROCEDURE_VERSION } from "@/lib/assistant/model/procedure";
import { HARNESS_CODE_VERSION, HARNESS_ID } from "@/lib/assistant-models/anthropic-plugin";
import { createMessagesPort } from "@/lib/assistant-models/anthropic-messages";
import { MODEL_CONFIG_VERSION } from "@/lib/assistant-models/messages-api";
import { failure, fakeFetch, fixture, json } from "@/lib/assistant-models/__tests__/adapter-helpers";
import { assistedRunFrom } from "../assisted-model";

const MICROGRID = "00000000-0000-4000-8000-0000000000a1";
const OP = "00000000-0000-4000-8000-0000000000c1";

const inv = (over: Partial<Investigation> = {}): Investigation => ({
  id: OP,
  microgridId: MICROGRID,
  organizationId: "00000000-0000-4000-8000-0000000000a0",
  windowDate: "2026-09-04",
  windowTz: "Africa/Kampala",
  windowZone: "microgrid",
  status: "running",
  failureCode: null,
  result: null,
  resultSize: null,
  createdAt: "2026-11-25T06:00:00Z",
  endedAt: null,
  ...over,
});
const ok = <T,>(data: T) => ({ ok: true as const, data });
const refuse = (status: 400 | 403 | 404 | 409 | 422 | 500 | 503, code: string) => operationsFailure({ status, code, message: `${code} message` });

const storedAs = (records: { id: string; snapshot: SiteDayEvidence }[]): InvestigationEvidence[] =>
  records.map((r) => ({
    id: r.id,
    attemptKey: "00000000-0000-4000-8000-0000000000aa",
    schemaName: "site-day-evidence/1",
    outcome: "read" in r.snapshot.items ? "refused" : "read",
    size: 1,
    capturedAt: "2026-11-25T06:00:04Z",
    snapshot: r.snapshot,
  }));

let captured: Awaited<ReturnType<typeof captureAllCases>>;
let evidence: InvestigationEvidence[];
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  try {
    captured = await captureAllCases();
    evidence = storedAs(captured.C01.records);
  } finally {
    vi.useRealTimers();
  }
});

type Answers = Partial<Record<"getInvestigation" | "captureEvidence" | "writeResult" | "reserveAssistantRun" | "finishAssistantRun", unknown>>;

const RUN_ID = "00000000-0000-4000-8000-0000000000d1";
const runRecord = (status = "running") => ({ id: RUN_ID, operationId: OP, status, startedAt: "2026-11-25T06:00:05Z" });
/** The reads the helper's harness never uses (it reads through the capability). */
const NO_READS: ReadPort = { read: async () => ({ ok: false, code: "not_listed" }) };

/**
 * A capability whose reads answer from a queue (the last answer repeats) and whose calls are kept, in order.
 * The run record's two calls are kept apart (`reserved`, `finished`), so `calls` is the investigation's own steps.
 */
function fake(answers: Answers & { gets?: unknown[] } = {}) {
  const calls: string[] = [];
  const finished: Record<string, unknown>[] = [];
  const reserved: unknown[][] = [];
  const gets = answers.gets ?? [ok({ investigation: inv(), evidence } satisfies InvestigationDetail)];
  let got = 0;
  const capability = {
    getInvestigation: vi.fn(async () => {
      calls.push("get");
      return gets[Math.min(got++, gets.length - 1)];
    }),
    captureEvidence: vi.fn(async () => {
      calls.push("capture");
      return answers.captureEvidence ?? ok({ disposition: "stored", evidence: { id: "x", outcome: "read", size: 1 }, investigation: { status: "running", failureCode: null } });
    }),
    writeResult: vi.fn(async () => {
      calls.push("result");
      return answers.writeResult ?? ok(inv({ status: "completed" }));
    }),
    reserveAssistantRun: vi.fn(async (...args: unknown[]) => {
      reserved.push(args);
      return answers.reserveAssistantRun ?? ok(runRecord());
    }),
    finishAssistantRun: vi.fn(async (_id: string, figures: Record<string, unknown>) => {
      finished.push(figures);
      return answers.finishAssistantRun ?? ok(runRecord(String(figures.status)));
    }),
    cancelInvestigation: vi.fn(),
    createInvestigation: vi.fn(),
    listInvestigations: vi.fn(),
  } as unknown as OperationsCapabilityContract;
  return { capability, calls, finished, reserved };
}

const allow: GateCheck = () => "allow";

function deps(capability: OperationsCapabilityContract, over: Partial<AssistedStepDeps> = {}, harness = echoHarness()): AssistedStepDeps {
  return {
    operations: capability,
    identity: REGISTERED_RUN_IDENTITY,
    harness: harness({ operations: capability, reads: NO_READS }),
    budgets: BUDGETS,
    gate: allow,
    ...over,
  };
}

describe("runAssistedStep", () => {
  it("runs the harness on the operation's own ids and writes what the echo double proposes, the investigator's result", async () => {
    const { capability, calls } = fake();
    const answer = await runAssistedStep(deps(capability), OP);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "completed", investigation: { status: "completed" } } });
    expect(capability.captureEvidence).not.toHaveBeenCalled();
    expect(calls.at(-1)).toBe("result");
    const [id, proposal] = (capability.writeResult as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(id).toBe(OP);
    expect(proposal).toEqual(investigate(evidence.map((e) => ({ id: e.id, snapshot: e.snapshot! }))));
    if (answer.ok && answer.data.outcome === "completed") {
      expect(answer.data.run.usage).toMatchObject({ modelCalls: 3, toolCalls: 2 });
    }
  });

  it("refuses a step that is not running, with no investigation id, and calls nothing else", async () => {
    const { capability, calls } = fake({ gets: [ok({ investigation: inv({ status: "cancelled" }), evidence: [] })] });
    const harness = vi.fn(() => ({ run: vi.fn() }) as unknown as Harness);
    const answer = await runAssistedStep(deps(capability, {}, harness as never), OP);
    expect(answer).toMatchObject({ ok: false, failure: { status: 409, code: "operation_not_running" }, investigationId: null });
    expect(calls).toEqual(["get"]);
  });

  it("passes on a refused load without an id", async () => {
    const { capability } = fake({ gets: [refuse(403, "operations_forbidden")] });
    expect(await runAssistedStep(deps(capability), OP)).toMatchObject({ ok: false, failure: { status: 403 }, investigationId: null });
  });

  it("asks the gate before anything is captured, and a no stops it there, naming the investigation", async () => {
    const { capability, calls } = fake({ gets: [ok({ investigation: inv(), evidence: [] })] });
    const gate = vi.fn<GateCheck>(() => "deny");
    const answer = await runAssistedStep(deps(capability, { gate }), OP);
    expect(answer).toMatchObject({ ok: false, failure: { status: 409, code: "operations_assistant_unavailable" }, investigationId: OP });
    expect(gate).toHaveBeenCalledWith(0, expect.any(AbortSignal));
    expect(calls).toEqual(["get"]);
  });

  it("reads a gate that throws as no", async () => {
    const { capability, calls } = fake();
    const answer = await runAssistedStep(deps(capability, { gate: () => { throw new Error("down"); } }), OP);
    expect(answer).toMatchObject({ ok: false, failure: { code: "operations_assistant_unavailable" } });
    expect(calls).toEqual(["get"]);
  });

  it("captures with the continue attempt key when no record is stored, then runs", async () => {
    const { capability } = fake({ gets: [ok({ investigation: inv(), evidence: [] }), ok({ investigation: inv(), evidence })] });
    const answer = await runAssistedStep(deps(capability), OP);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(capability.captureEvidence).toHaveBeenCalledWith(OP, { attemptKey: continueAttemptKey(OP) });
  });

  it("answers a capture that ended the investigation, or found the day not over, without running or writing", async () => {
    for (const disposition of ["operation_failed", "waiting"] as const) {
      const ended = inv(disposition === "waiting" ? {} : { status: "failed", failureCode: "access_refused" });
      const { capability, calls } = fake({
        gets: [ok({ investigation: inv(), evidence: [] }), ok({ investigation: ended, evidence: [] })],
        captureEvidence: ok({ disposition, investigation: { status: ended.status, failureCode: ended.failureCode } }),
      });
      const harness = vi.fn(() => ({ run: vi.fn() }) as unknown as Harness);
      const answer = await runAssistedStep(deps(capability, {}, harness as never), OP);
      expect(answer).toEqual({ ok: true, data: { outcome: disposition === "waiting" ? "waiting" : "failed", investigation: ended } });
      expect(calls).not.toContain("result");
    }
  });

  it("returns a refused capture with the investigation's id, running", async () => {
    const { capability } = fake({ gets: [ok({ investigation: inv(), evidence: [] })], captureEvidence: refuse(500, "operations_capture_failed") });
    expect(await runAssistedStep(deps(capability), OP)).toMatchObject({ ok: false, failure: { code: "operations_capture_failed" }, investigationId: OP });
  });

  it("asks the gate and reads the operation before every model call, and a cancel stops the next one", async () => {
    // Reads: the load, the first model call's check, the read tool, then a cancel before the second call.
    const running = ok({ investigation: inv(), evidence });
    const cancelled = ok({ investigation: inv({ status: "cancelled" }), evidence });
    const { capability, calls } = fake({ gets: [running, running, running, cancelled] });
    const gate = vi.fn<GateCheck>(() => "allow");
    const answer = await runAssistedStep(deps(capability, { gate }), OP);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied", refusal: null, investigation: { status: "cancelled" } } });
    expect(gate.mock.calls.map(([step]) => step)).toEqual([0, 1, 2]);
    expect(calls).not.toContain("result");
  });

  it("stops before the next model call when the gate says no mid-run, and writes nothing", async () => {
    const { capability, calls } = fake();
    let asked = 0;
    const gate: GateCheck = () => (asked++ < 2 ? "allow" : "deny");
    const answer = await runAssistedStep(deps(capability, { gate }), OP);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied" } });
    expect(calls).not.toContain("result");
  });

  it("asks the gate once more before the write, so consent withdrawn during the last model call stores nothing", async () => {
    const { capability, calls } = fake();
    // Steps 0 to 3 are before the model calls; the next one is the write's.
    const gate = vi.fn<GateCheck>((step) => (step >= 4 ? "deny" : "allow"));
    const answer = await runAssistedStep(deps(capability, { gate }), OP);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied", refusal: null, investigation: { status: "running" } } });
    expect(gate.mock.calls.map(([step]) => step)).toEqual([0, 1, 2, 3, 4]);
    expect(calls).not.toContain("result");
    expect(capability.writeResult).not.toHaveBeenCalled();
  });

  it("stops as aborted when the caller aborts while the last gate check is pending, and writes nothing", async () => {
    const { capability, calls } = fake();
    const controller = new AbortController();
    // The write's own ask is the step after the three model calls' checks.
    const gate = vi.fn<GateCheck>((step) => {
      if (step >= 4) controller.abort();
      return "allow";
    });
    const answer = await runAssistedStep(deps(capability, { gate, signal: controller.signal }), OP);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "aborted", investigation: { status: "running" } } });
    expect(gate.mock.calls.map(([step]) => step)).toContain(4);
    expect(calls).not.toContain("result");
    expect(capability.writeResult).not.toHaveBeenCalled();
  });

  it("reads a gate that throws before the write as no", async () => {
    const { capability } = fake();
    const gate = vi.fn<GateCheck>((step) => {
      if (step >= 4) throw new Error("down");
      return "allow";
    });
    expect(await runAssistedStep(deps(capability, { gate }), OP)).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied" } });
    expect(capability.writeResult).not.toHaveBeenCalled();
  });

  it("leaves the operation running and writes nothing for each way the harness stops", async () => {
    const stops: [name: string, harness: () => Harness, reason: string, budgets?: typeof BUDGETS][] = [
      ["a budget", () => echoHarness()({ operations: fake().capability, reads: NO_READS }), "budget_model_calls", { ...BUDGETS, modelCalls: 1 }],
      ["a refused tool", () => echoHarness({ calls: ["nope"] })({ operations: fake().capability, reads: NO_READS }), "tool_refused"],
      [
        "a provider that fails",
        () => createHarness({ registry: testRegistry(), reads: { read: async () => { throw new Error("x"); } }, model: { next: async () => { throw new Error("provider"); } } }),
        "adapter_failed",
      ],
      [
        "a proposal that is not a result",
        () => createHarness({ registry: testRegistry(), reads: { read: async () => ({ ok: true, rows: [], evidenceIds: [] }) }, model: { next: async () => ({ kind: "proposal", result: { nope: true }, usage: { tokens: 0, cost: 0 } }) } }),
        "proposal_invalid",
      ],
      [
        "a refused read",
        () => createHarness({ registry: testRegistry(), reads: { read: async () => ({ ok: false, code: "assistant_disabled" }) }, model: { next: async () => ({ kind: "tool_calls", calls: [{ tool: "read_investigation" }], usage: { tokens: 0, cost: 0 } }) } }),
        "read_refused",
      ],
    ];
    for (const [name, make, reason, budgets] of stops) {
      const { capability, calls } = fake();
      const answer = await runAssistedStep({ operations: capability, identity: REGISTERED_RUN_IDENTITY, harness: make(), budgets: budgets ?? BUDGETS, gate: allow }, OP);
      expect(answer, name).toMatchObject({ ok: true, data: { outcome: "stopped", reason, investigation: { status: "running" } } });
      expect(calls, name).not.toContain("result");
      expect(calls, name).not.toContain("capture");
    }
  });

  it("stops as aborted when the caller aborts, and writes nothing", async () => {
    const { capability, calls } = fake();
    const controller = new AbortController();
    const answer = await runAssistedStep(
      deps(capability, { signal: controller.signal }, echoHarness({ beforeStep: (step) => { if (step === 2) controller.abort(); } })),
      OP
    );
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "aborted" } });
    expect(calls).not.toContain("result");
  });

  it("reads the operation again immediately before the write, and writes nothing for one that ended meanwhile", async () => {
    const running = ok({ investigation: inv(), evidence });
    const cancelled = ok({ investigation: inv({ status: "cancelled" }), evidence });
    // The load, three model calls' checks, the read tool, then the read before the write.
    const { capability, calls } = fake({ gets: [running, running, running, running, running, cancelled] });
    const answer = await runAssistedStep(deps(capability), OP);
    expect(answer).toMatchObject({ ok: false, failure: { status: 409, code: "operation_not_running" }, investigationId: null });
    expect(calls).not.toContain("result");
  });

  it("leaves the operation running when the database refuses the proposal, whatever the refusal", async () => {
    for (const code of ["result_citation_invalid", "result_shape_invalid", "result_too_large"]) {
      const { capability } = fake({ writeResult: refuse(409, code) });
      const answer = await runAssistedStep(deps(capability), OP);
      expect(answer, code).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "proposal_refused", refusal: code, investigation: { status: "running" } } });
    }
  });

  it("answers a write refused because the investigation ended meanwhile with no id, and any other refusal with it", async () => {
    expect(await runAssistedStep(deps(fake({ writeResult: refuse(409, "operation_not_running") }).capability), OP)).toMatchObject({
      ok: false,
      failure: { code: "operation_not_running" },
      investigationId: null,
    });
    for (const [status, code] of [[409, "operations_disabled"], [403, "operations_forbidden"], [503, "operations_unavailable"]] as const) {
      expect(await runAssistedStep(deps(fake({ writeResult: refuse(status, code) }).capability), OP), code).toMatchObject({
        ok: false,
        failure: { status, code },
        investigationId: OP,
      });
    }
  });

  it("answers a harness that throws as a refusal that names the investigation, writing nothing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { capability, calls } = fake();
    const answer = await runAssistedStep(
      { operations: capability, identity: REGISTERED_RUN_IDENTITY, harness: { run: async () => { throw new TypeError("secret detail"); } }, budgets: BUDGETS, gate: allow },
      OP
    );
    expect(answer).toMatchObject({ ok: false, failure: { status: 500, code: "operations_assist_failed" }, investigationId: OP });
    expect(JSON.stringify(answer)).not.toContain("secret detail");
    expect(log).toHaveBeenCalledWith("MGM assisted step failed", { name: "TypeError" });
    expect(calls).not.toContain("result");
    log.mockRestore();
  });
});

describe("the run record (ADR-009 decision 6)", () => {
  it("reserves the one run after the capture and before the first model call, naming the harness", async () => {
    const order: string[] = [];
    const { capability } = fake({ gets: [ok({ investigation: inv(), evidence: [] }), ok({ investigation: inv(), evidence })] });
    (capability.captureEvidence as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push("capture");
      return ok({ disposition: "stored", evidence: { id: "x", outcome: "read", size: 1 }, investigation: { status: "running", failureCode: null } });
    });
    (capability.reserveAssistantRun as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push("reserve");
      return ok(runRecord());
    });
    const gate = vi.fn<GateCheck>((step) => {
      if (step >= 1) order.push(`model ${step}`);
      return "allow";
    });
    await runAssistedStep(deps(capability, { gate }), OP);
    expect(order.slice(0, 3)).toEqual(["capture", "reserve", "model 1"]);
    expect((capability.reserveAssistantRun as ReturnType<typeof vi.fn>).mock.calls).toEqual([[OP, REGISTERED_RUN_IDENTITY]]);
  });

  it("refuses a second run, or one past the cap, before any model call, naming the running investigation and recording nothing", async () => {
    for (const code of ["agent_run_exists", "agent_run_cap_reached"]) {
      const { capability, finished, calls } = fake({ reserveAssistantRun: refuse(409, code) });
      const harness = vi.fn(() => ({ run: vi.fn() }) as unknown as Harness);
      const answer = await runAssistedStep(deps(capability, {}, harness as never), OP);
      expect(answer, code).toMatchObject({ ok: false, failure: { status: 409, code }, investigationId: OP });
      expect(finished, code).toEqual([]);
      expect(calls, code).not.toContain("result");
    }
  });

  it("answers an investigation that ended before the reservation as not running, with no id", async () => {
    const { capability } = fake({ reserveAssistantRun: refuse(409, "operation_not_running") });
    expect(await runAssistedStep(deps(capability), OP)).toMatchObject({ ok: false, failure: { code: "operation_not_running" }, investigationId: null });
  });

  it("keeps the run's input and output tokens apart when the harness reports its output tokens", async () => {
    const { capability, finished } = fake();
    const reporting: Harness = {
      run: async () => ({
        status: "stopped",
        reason: "budget_cost",
        usage: { modelCalls: 2, toolCalls: 1, tokens: 1_000, cost: 0.25, outputTokens: 300 },
        trace: [{ kind: "step_start", step: 1 }, { kind: "budget_stop", step: 2, budget: "cost" }],
      }),
    };
    await runAssistedStep(deps(capability, {}, (() => reporting) as never), OP);
    expect(finished[0]).toMatchObject({ status: "stopped_budget", steps: 2, inputTokens: 700, outputTokens: 300, costMicro: 250_000 });
  });

  it("reserves nothing for a capture that ended the investigation or found the day not over", async () => {
    for (const disposition of ["operation_failed", "waiting"] as const) {
      const { capability, reserved } = fake({
        gets: [ok({ investigation: inv(), evidence: [] }), ok({ investigation: inv(), evidence: [] })],
        captureEvidence: ok({ disposition, investigation: { status: "running", failureCode: null } }),
      });
      await runAssistedStep(deps(capability), OP);
      expect(reserved).toEqual([]);
    }
  });

  it("ends the run as completed with the run's own counts, once, and says it was recorded", async () => {
    const { capability, finished } = fake();
    const answer = await runAssistedStep(deps(capability), OP);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ status: "completed", steps: 3, toolCalls: 2, inputTokens: 0, outputTokens: 0, costMicro: 0 });
    expect(Array.isArray(finished[0].trace)).toBe(true);
    expect((finished[0].trace as { kind: string }[]).map((event) => event.kind)).toContain("proposed_result");
    expect((capability.finishAssistantRun as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(RUN_ID);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "completed", run: { recorded: true } } });
  });

  it("records each way a run stops under the status the table has for it", async () => {
    const budget = fake();
    await runAssistedStep(deps(budget.capability, { budgets: { ...BUDGETS, modelCalls: 1 } }), OP);
    expect(budget.finished[0]).toMatchObject({ status: "stopped_budget", steps: 1 });

    const refused = fake({ writeResult: refuse(422, "result_citation_invalid") });
    await runAssistedStep(deps(refused.capability), OP);
    expect(refused.finished[0]).toMatchObject({ status: "error" });

    const refusedTool = fake();
    await runAssistedStep(deps(refusedTool.capability, {}, echoHarness({ calls: ["nope"] })), OP);
    expect(refusedTool.finished[0]).toMatchObject({ status: "error" });

    const denied = fake();
    await runAssistedStep(deps(denied.capability, { gate: (step) => (step >= 2 ? "deny" : "allow") }), OP);
    expect(denied.finished[0]).toMatchObject({ status: "error" });
  });

  it("records a run that a cancel ended, mid-run or before the write, as stopped by the cancel", async () => {
    const running = ok({ investigation: inv(), evidence });
    const cancelled = ok({ investigation: inv({ status: "cancelled" }), evidence });
    const between = fake({ gets: [running, running, running, cancelled] });
    expect(await runAssistedStep(deps(between.capability), OP)).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "gate_denied" } });
    expect(between.finished[0]).toMatchObject({ status: "stopped_cancel" });

    const before = fake({ gets: [running, running, running, running, running, cancelled] });
    expect(await runAssistedStep(deps(before.capability), OP)).toMatchObject({ ok: false, failure: { code: "operation_not_running" } });
    expect(before.finished[0]).toMatchObject({ status: "stopped_cancel" });

    const late = fake({ writeResult: refuse(409, "operation_not_running") });
    await runAssistedStep(deps(late.capability), OP);
    expect(late.finished[0]).toMatchObject({ status: "stopped_cancel" });
  });

  it("records a harness that threw as an error with no figures, and still answers the refusal", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { capability, finished } = fake();
    const answer = await runAssistedStep(
      { operations: capability, identity: REGISTERED_RUN_IDENTITY, harness: { run: async () => { throw new TypeError("x"); } }, budgets: BUDGETS, gate: allow },
      OP
    );
    expect(answer).toMatchObject({ ok: false, failure: { code: "operations_assist_failed" } });
    expect(finished).toEqual([expect.objectContaining({ status: "error", steps: 0, toolCalls: 0, trace: [] })]);
    log.mockRestore();
  });

  it("ends the run even when the step itself throws, and does not hide the error", async () => {
    const { capability, finished } = fake();
    // The read before the write throws.
    (capability.writeResult as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      throw new Error("boom");
    });
    await expect(runAssistedStep(deps(capability), OP)).rejects.toThrow("boom");
    expect(finished).toEqual([expect.objectContaining({ status: "error" })]);
  });

  it("keeps the harness's figures and trace in the record when the step throws after the harness returned", async () => {
    const proposedKinds = (trace: unknown) => (trace as { kind: string }[]).map((event) => event.kind);
    // The write of the proposal throws.
    const writing = fake();
    (writing.capability.writeResult as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      throw new Error("boom");
    });
    await expect(runAssistedStep(deps(writing.capability), OP)).rejects.toThrow("boom");
    expect(writing.finished).toHaveLength(1);
    expect(writing.finished[0]).toMatchObject({ status: "error", steps: 3, toolCalls: 2 });
    expect(proposedKinds(writing.finished[0].trace)).toContain("proposed_result");

    // The read of the investigation after a stop throws (the harness stopped on a budget).
    const reading = fake({
      gets: [ok({ investigation: inv(), evidence } satisfies InvestigationDetail)],
    });
    const stoppedHarness: Harness = {
      run: async () => ({
        status: "stopped",
        reason: "budget_tool_calls",
        usage: { modelCalls: 2, toolCalls: 2, tokens: 7, cost: 0.5 },
        trace: [{ kind: "step_start", step: 1 }, { kind: "budget_stop", step: 2, budget: "tool_calls" }],
      }),
    };
    let reads = 0;
    (reading.capability.getInvestigation as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      reads += 1;
      // The first read loads the investigation; the one in `stoppedAnswer` throws.
      if (reads > 1) throw new Error("db down");
      return ok({ investigation: inv(), evidence } satisfies InvestigationDetail);
    });
    await expect(runAssistedStep(deps(reading.capability, {}, (() => stoppedHarness) as never), OP)).rejects.toThrow("db down");
    expect(reading.finished).toEqual([
      expect.objectContaining({ status: "error", steps: 2, toolCalls: 2, inputTokens: 7, costMicro: 500_000 }),
    ]);
    expect(proposedKinds(reading.finished[0].trace)).toEqual(["step_start", "budget_stop"]);
  });

  it("answers as it would when the run's end is refused (the plugin was turned off, say), saying it was not recorded", async () => {
    const { capability } = fake({ finishAssistantRun: refuse(409, "operations_disabled") });
    expect(await runAssistedStep(deps(capability), OP)).toMatchObject({ ok: true, data: { outcome: "completed", run: { recorded: false } } });
    // A finish that throws is the same: never an error of the step.
    const throwing = fake();
    (throwing.capability.finishAssistantRun as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("down"));
    expect(await runAssistedStep(deps(throwing.capability), OP)).toMatchObject({ ok: true, data: { outcome: "completed", run: { recorded: false } } });
  });

  it("cuts each figure to the table's bounds, so a figure past one is not the reason a run reads as an error", async () => {
    const { capability, finished } = fake();
    const heavy: Harness = {
      run: async () => ({
        status: "stopped",
        reason: "budget_tokens",
        trace: [],
        usage: { modelCalls: 40, toolCalls: 30, tokens: 5e12, cost: 9e12 },
      }),
    };
    await runAssistedStep(deps(capability, {}, (() => heavy) as never), OP);
    expect(finished[0]).toMatchObject({
      status: "stopped_budget",
      steps: 12,
      toolCalls: 8,
      inputTokens: 1_000_000_000,
      costMicro: 1_000_000_000,
    });
  });

  it("records the cost in millionths of the provider's unit", async () => {
    const { capability, finished } = fake();
    const priced = (cost: number): Harness => ({
      run: async () => ({ status: "stopped", reason: "budget_cost", trace: [], usage: { modelCalls: 1, toolCalls: 0, tokens: 1, cost } }),
    });
    await runAssistedStep(deps(capability, {}, (() => priced(0.37)) as never), OP);
    expect(finished[0]).toMatchObject({ costMicro: 370_000 });
    // A cost too small to show in millionths is zero; one past the table's bound is the bound.
    const tiny = fake();
    await runAssistedStep(deps(tiny.capability, {}, (() => priced(1e-9)) as never), OP);
    expect(tiny.finished[0]).toMatchObject({ costMicro: 0 });
    const huge = fake();
    await runAssistedStep(deps(huge.capability, {}, (() => priced(1e300 * 1e10)) as never), OP);
    expect(huge.finished[0]).toMatchObject({ costMicro: 1_000_000_000 });
  });

  it("cuts a latency past the table's bound, and keeps one at it", async () => {
    const run = async (elapsedMs: number) => {
      const { capability, finished } = fake();
      let t = 0;
      // The step reads the clock when the run starts and when it ends.
      await runAssistedStep(deps(capability, { now: () => ((t += elapsedMs), t) }), OP);
      return finished[0].latencyMs;
    };
    // Each read of the clock moves it on by the same amount, so the run's duration is a multiple of it.
    expect(await run(300_000)).toBe(300_000);
    expect(await run(400_000)).toBe(300_000);
    expect(await run(1e9)).toBe(300_000);
  });

  it("keeps a trace that is too long for the record by leaving out the evidence pointers of its tool calls, not its events", async () => {
    const { capability, finished } = fake();
    const pointer = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}#/items/meter_readings/${"d".repeat(48)}`;
    const pointers = Array.from({ length: 200 }, (_, n) => pointer(n));
    const long: Harness = {
      run: async () => ({
        status: "stopped",
        reason: "budget_tool_calls",
        usage: { modelCalls: 2, toolCalls: 2, tokens: 0, cost: 0 },
        trace: [
          { kind: "step_start", step: 1 },
          { kind: "tool_call", step: 1, tool: "read_investigation", evidence: pointers },
          { kind: "tool_call", step: 1, tool: "investigate_stored", evidence: pointers },
          { kind: "budget_stop", step: 2, budget: "tool_calls" },
        ],
      }),
    };
    await runAssistedStep(deps(capability, {}, (() => long) as never), OP);
    const trace = finished[0].trace as { kind: string; evidence?: unknown[] }[];
    expect(trace.map((event) => event.kind)).toEqual(["step_start", "tool_call", "tool_call", "budget_stop"]);
    expect(trace.filter((event) => event.kind === "tool_call").every((event) => event.evidence?.length === 0)).toBe(true);
    expect(JSON.stringify(trace).length).toBeLessThan(16_000);
    // A trace that fits is kept whole.
    const small = fake();
    await runAssistedStep(deps(small.capability), OP);
    expect((small.finished[0].trace as { evidence?: unknown[] }[]).some((event) => (event.evidence?.length ?? 0) > 0)).toBe(true);
  });

  it("measures a trace by the text the database prints for it (a space after every separator), not by compact JSON", () => {
    const trace: TraceEvent[] = [
      { kind: "step_start", step: 1 },
      { kind: "tool_call", step: 1, tool: "read_investigation", evidence: ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002#/items/a"] },
      { kind: "budget_stop", step: 2, budget: "tool_calls" },
    ];
    // Postgres prints jsonb as {"kind": "step_start", "step": 1}.
    expect(traceStoredBytes([trace[0]])).toBe(`[{"kind": "step_start", "step": 1}]`.length);
    expect(traceStoredBytes(trace)).toBeGreaterThan(JSON.stringify(trace).length);
    expect(traceStoredBytes([])).toBe(2);
  });

  it("strips a trace whose compact JSON fits the database's bound but whose stored text does not", () => {
    // Pointers of one length, so the trace can be tuned to the byte: past the
    // bound (16,000) by the stored text's separators, under it as compact JSON.
    const pointer = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const make = (pointers: number) =>
      Array.from({ length: 4 }, (_, i) => ({
        kind: "tool_call" as const,
        step: i + 1,
        tool: "read_investigation",
        evidence: Array.from({ length: Math.floor(pointers / 4) }, (_, n) => pointer(i * 1000 + n)),
      }));
    let count = 4;
    while (traceStoredBytes(make(count)) <= 16_000) count += 4;
    const over = make(count);
    // The first trace over the bound as the database prints it is still under it as compact JSON.
    expect(JSON.stringify(over).length).toBeLessThanOrEqual(16_000);
    expect(traceStoredBytes(over)).toBeGreaterThan(16_000);
    expect(traceStoredBytes(over)).toBeLessThanOrEqual(16_384);
    expect(fitTrace(over).every((event) => event.kind !== "tool_call" || event.evidence.length === 0)).toBe(true);
    // One pointer fewer per event, and it is kept whole.
    const under = make(count - 4);
    expect(traceStoredBytes(under)).toBeLessThanOrEqual(16_000);
    expect(fitTrace(under)).toBe(under);
    // Whatever it keeps is under the database's own bound.
    expect(traceStoredBytes(fitTrace(over))).toBeLessThan(16_384);
  });

  it("measures latency with the clock it is given", async () => {
    const { capability, finished } = fake();
    let t = 1_000;
    await runAssistedStep(deps(capability, { now: () => (t += 250) }), OP);
    expect((finished[0].latencyMs as number) % 250).toBe(0);
    expect(finished[0].latencyMs).toBeGreaterThan(0);
  });

  it("answers an investigation that belongs to another microgrid as not found, before anything else is called", async () => {
    const { capability, calls, reserved } = fake();
    const answer = await runAssistedStep(deps(capability, { microgridId: "00000000-0000-4000-8000-0000000000ff" }), OP);
    expect(answer).toMatchObject({ ok: false, failure: { status: 404, code: "operations_not_found" }, investigationId: null });
    expect(calls).toEqual(["get"]);
    expect(reserved).toEqual([]);
    // The path's own microgrid, in either case, is accepted.
    expect(await runAssistedStep(deps(fake().capability, { microgridId: MICROGRID.toUpperCase() }), OP)).toMatchObject({ ok: true });
  });
});

describe("every case, with the echo double over a fake capability", () => {
  // The database accepting the investigator's result for each of the 24 is cases.db.test.ts; the full path
  // through the database for a subset is assisted-step.db.test.ts (each of its cases costs seconds).
  it.each(CASES.map((c) => c.id))("%s: the step proposes the investigator's result, and the schema takes it", async (id) => {
    const records = storedAs(captured[id].records);
    const { capability } = fake({ gets: [ok({ investigation: inv(), evidence: records })] });
    const answer = await runAssistedStep(deps(capability), OP);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "completed" } });
    const [, proposal] = (capability.writeResult as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(proposal).toEqual(investigate(captured[id].records));
    expect(siteDayResultSchema.safeParse(proposal).success).toBe(true);
  });
});

describe("startInvestigation with stopAfterCapture", () => {
  const query = { microgrid_id: MICROGRID, date: "2026-09-04" };
  const stored = ok({ disposition: "stored", evidence: { id: "x", outcome: "read", size: 1 }, investigation: { status: "running", failureCode: null } });

  it("captures and returns the running investigation without writing the investigator's result", async () => {
    const { capability, calls } = fake({ captureEvidence: stored });
    (capability.createInvestigation as ReturnType<typeof vi.fn>).mockResolvedValue(ok(inv()));
    const started = await startInvestigation(capability, query, { stopAfterCapture: true });
    expect(started).toEqual({ ok: true, data: { outcome: "captured", investigation: inv() } });
    expect(calls).toEqual(["capture", "get"]);
    expect(capability.writeResult).not.toHaveBeenCalled();
  });

  it("answers a failed or waiting capture as a start does", async () => {
    const { capability } = fake({ captureEvidence: ok({ disposition: "waiting", investigation: { status: "running", failureCode: null } }) });
    (capability.createInvestigation as ReturnType<typeof vi.fn>).mockResolvedValue(ok(inv()));
    expect(await startInvestigation(capability, query, { stopAfterCapture: true })).toMatchObject({ ok: true, data: { outcome: "waiting" } });
  });

  it("writes the result as before when the option is off", async () => {
    const { capability, calls } = fake({ captureEvidence: stored });
    (capability.createInvestigation as ReturnType<typeof vi.fn>).mockResolvedValue(ok(inv()));
    expect(await startInvestigation(capability, query, {})).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(calls).toEqual(["capture", "get", "result"]);
  });
});

describe("investigate_stored", () => {
  const rows = () => evidenceRows(evidence);

  it("is the investigator over the rows it is given, citing what the result cites", async () => {
    const answer = await CALCULATIONS.investigate_stored(rows());
    const expected = investigate(evidence.map((e) => ({ id: e.id, snapshot: e.snapshot! })));
    expect(answer.output).toEqual(JSON.parse(JSON.stringify(expected)));
    const cited = [...expected.findings.flatMap((f) => f.cites), ...expected.unavailable.flatMap((u) => u.cites)];
    expect(answer.evidenceIds).toEqual([...new Set(cited)]);
  });

  it("fails closed on no rows, a row of another kind, and a snapshot that is not stored evidence", () => {
    expect(() => CALCULATIONS.investigate_stored([])).toThrow();
    expect(() => CALCULATIONS.investigate_stored([{ site: "synthetic", n: 1 }])).toThrow();
    expect(() => CALCULATIONS.investigate_stored([{ kind: "evidence_record", evidence: evidence[0].id, snapshot: { schema: "nope" }, records: 1 }])).toThrow();
    expect(() => CALCULATIONS.investigate_stored([...rows(), { kind: "other" }])).toThrow();
  });

  it("never answers from a partial input: fewer distinct records than the rows say, or rows that disagree, or no count, stop the run", () => {
    // An investigation of two records (no captured case holds more than one), so one can be dropped.
    const [a, b] = [captured.C01.records[0], captured.C14.records[0]];
    expect(a.id).not.toBe(b.id);
    const row = (r: { id: string; snapshot: unknown }) => ({ kind: "evidence_record", evidence: r.id, snapshot: r.snapshot as never, records: 2 });
    const all = [row(a), row(b)];
    // A record dropped on the way in: the rows still say how many there were.
    expect(() => CALCULATIONS.investigate_stored(all.slice(1))).toThrow(/of the investigation's/);
    expect(() => CALCULATIONS.investigate_stored(all.slice(0, 1))).toThrow(/of the investigation's/);
    // A repeat of one record is not a second record.
    expect(() => CALCULATIONS.investigate_stored([all[0], all[0]])).toThrow(/of the investigation's/);
    // Rows that disagree, a missing count, and one that is not a count.
    expect(() => CALCULATIONS.investigate_stored([all[0], { ...all[1], records: all.length + 1 }])).toThrow(/disagree/);
    for (const records of [undefined, 0, -1, 1.5, "2", null]) {
      expect(() => CALCULATIONS.investigate_stored(all.map((row) => ({ ...row, records })) as never)).toThrow(/count of the investigation/);
    }
    // All of them is the whole input.
    expect(() => CALCULATIONS.investigate_stored(all)).not.toThrow();
  });

  it("counts a record once however often the run read it: repeated rows give the investigator's result for each of the 24 cases", async () => {
    for (const [id, { records }] of Object.entries(captured)) {
      const once = records.map((r) => ({ kind: "evidence_record", evidence: r.id, snapshot: r.snapshot as never, records: records.length }));
      const single = await CALCULATIONS.investigate_stored(once);
      expect(await CALCULATIONS.investigate_stored([...once, ...once]), id).toEqual(single);
      expect(await CALCULATIONS.investigate_stored([...once, ...once, ...once]), id).toEqual(single);
      expect(single.output, id).toEqual(JSON.parse(JSON.stringify(investigate(records))));
    }
  });

  it("stops the run when a repeated evidence id carries a different snapshot", () => {
    const [a, b] = [captured.C01.records[0], captured.C14.records[0]];
    const row = (id: string, snapshot: unknown) => ({ kind: "evidence_record", evidence: id, snapshot: snapshot as never, records: 1 });
    expect(() => CALCULATIONS.investigate_stored([row(a.id, a.snapshot), row(a.id, b.snapshot)])).toThrow(TypeError);
  });

  it("takes no id and so reads nothing by one: its function takes the rows alone", () => {
    expect(CALCULATIONS.investigate_stored.length).toBe(1);
  });
});

describe("what the installation registers", () => {
  it("is the scripted double, and the harness built from the model provider registry, and nothing else", () => {
    expect(REGISTERED_HARNESS_KINDS).toEqual(["scripted", "provider"]);
  });

  it("keeps the Ask the assistant step honest about where a run goes (ADR-009 decision 5, one switch)", () => {
    // A harness that reaches a model sends an organization's data to the provider only on a person's
    // confirmed click, and the step names the provider only when the destination says "provider": the
    // pull request that registers one (A3-12) set it, and this fails if one is registered without it.
    const reachesAModel = REGISTERED_HARNESS_KINDS.some((kind) => kind !== "scripted");
    expect(ASSISTED_RUN_DESTINATION).toBe(reachesAModel ? "provider" : "none");
  });

  it("reads through the reader it is given: what that reader returns is what the proposal is made from", async () => {
    const { capability, calls } = fake();
    const reader = readsFrom(capability);
    const answer = await runAssistedStep(
      { operations: capability, identity: REGISTERED_RUN_IDENTITY, harness: registeredHarness({ operations: capability, reads: reader }), budgets: REGISTERED_BUDGETS, gate: allow },
      OP
    );
    expect(answer).toMatchObject({ ok: true, data: { outcome: "completed", investigation: { status: "completed" } } });
    // The reader was asked, and its rows are what the calculation proposed from (a refusing reader stops the run, below).
    expect(reader.reads).toBeGreaterThan(0);
    expect(calls.at(-1)).toBe("result");
  });

  it("stops at the first read that the reader it is given refuses, leaving the operation running", async () => {
    const { capability, calls } = fake();
    const answer = await runAssistedStep(
      { operations: capability, identity: REGISTERED_RUN_IDENTITY, harness: registeredHarness({ operations: capability, reads: NO_READS }), budgets: REGISTERED_BUDGETS, gate: allow },
      OP
    );
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "read_refused", investigation: { status: "running" } } });
    expect(calls).not.toContain("result");
  });

  it("names the run in the table's own tokens", () => {
    expect(REGISTERED_RUN_IDENTITY).toEqual({ harnessId: "scripted", harnessVersion: "1", modelConfigId: "scripted-echo" });
    expect(REGISTERED_RUN_IDENTITY.harnessId).toMatch(/^[a-z0-9][a-z0-9._:/-]{0,63}$/);
    expect(REGISTERED_RUN_IDENTITY.harnessVersion).toMatch(/^(?=.*[0-9])[a-z0-9]+([._-][a-z0-9]+){0,4}$/);
    expect(REGISTERED_RUN_IDENTITY.modelConfigId).toMatch(/^[a-z0-9][a-z0-9._:/-]{0,63}$/);
  });

  it("holds no way to reach a model in the assistant or operations code: no network call, no vendor address, no credential", () => {
    const roots = [path.resolve(__dirname, "../../assistant"), path.resolve(__dirname, "..")];
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((entry) => {
        const full = path.join(dir, entry);
        if (entry === "__tests__") return [];
        return statSync(full).isDirectory() ? files(full) : /\.(?:[cm]?[jt]sx?)$/.test(entry) ? [full] : [];
      });
    const reach = /\bfetch\s*\(|XMLHttpRequest|WebSocket|node:https?\b|api\.anthropic|anthropic|openai|ANTHROPIC|API_KEY/i;
    // The one file that names the provider, as text a person reads in the confirm step (ADR-009 decision 5,
    // code-owned): it still may not call or reach anything, which the same pattern less the vendor's name checks.
    const NAMES_PROVIDER = path.resolve(__dirname, "../surface/assist-notice.ts");
    const reachWithoutVendorName = /\bfetch\s*\(|XMLHttpRequest|WebSocket|node:https?\b|openai|API_KEY/i;
    const offenders = roots
      .flatMap(files)
      .filter((file) => (file === NAMES_PROVIDER ? reachWithoutVendorName : reach).test(readFileSync(file, "utf8")));
    expect(offenders.map((file) => path.relative(path.resolve(__dirname, "../../.."), file))).toEqual([]);
  });
});

describe("a run on the model provider's harness", () => {
  const MODEL = "claude-sonnet-5-5";
  const IDENTITY = { harnessId: HARNESS_ID, harnessVersion: `${HARNESS_CODE_VERSION}.${PROCEDURE_VERSION}`, modelConfigId: `${MODEL}:${MODEL_CONFIG_VERSION}` };

  /** The step with the provider's harness over the Messages adapter, replies recorded and a fake fetch the only way out. */
  async function onProvider(replies: Response[], setup: { records?: InvestigationEvidence[]; answers?: Answers } = {}) {
    const records = setup.records ?? evidence;
    const net = fakeFetch(replies);
    const registry = new ModelProviderRegistry();
    registry.register({
      name: "anthropic",
      host: "api.anthropic.com",
      model: MODEL,
      identity: IDENTITY,
      create: (options) =>
        createMessagesPort({ credential: new ModelCredential("sk-synthetic-run-key-0123456789"), options, fetch: net.fetch, sleep: async () => {}, report: () => {} }),
    });
    const run = assistedRunFrom(registry);
    const made = fake({ gets: [ok({ investigation: inv(), evidence: records } satisfies InvestigationDetail)], ...setup.answers });
    const reads = readsFrom(made.capability);
    const answer = await runAssistedStep(
      { operations: made.capability, identity: run.identity, harness: run.harness({ operations: made.capability, reads }), budgets: run.budgets, gate: allow },
      OP
    );
    return { ...made, fetch: net.fetch, requests: net.calls, answer, reads, run };
  }

  const resultOf = (records: InvestigationEvidence[]) => investigate(records.map((e) => ({ id: e.id, snapshot: e.snapshot! })));
  const replies = (result: unknown) => [
    json(fixture("reply-read.json")),
    json(fixture("reply-calc.json")),
    json(fixture("reply-final.json", { RESULT: JSON.stringify(result) })),
  ];

  it("reads, calculates and writes what the model proposed, through the capability's result function, with the run recorded under the model's identity and its own figures", async () => {
    const { answer, calls, reserved, finished, capability } = await onProvider(replies(resultOf(evidence)));
    expect(answer).toMatchObject({ ok: true, data: { outcome: "completed", investigation: { status: "completed" } } });
    expect(calls.at(-1)).toBe("result");
    expect((capability.writeResult as ReturnType<typeof vi.fn>).mock.calls[0][1]).toEqual(resultOf(evidence));
    // The run record names the harness, its version with the procedure's, and the model with its configuration's version.
    expect(reserved[0][1]).toEqual({ harnessId: "messages-loop", harnessVersion: "1.p1", modelConfigId: "claude-sonnet-5-5:c1" });
    expect(calls).toContain("get");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({
      status: "completed",
      steps: 3,
      toolCalls: 2,
      inputTokens: 2100 + 9800 + 10400,
      outputTokens: 180 + 90 + 420,
      // (22,300 input at 2.00 + 690 output at 10.00) per million, in millionths.
      costMicro: 51_500,
    });
  });

  it("makes its three requests only through the fake and none through the platform's fetch", async () => {
    const native = vi.spyOn(globalThis, "fetch");
    try {
      const { fetch } = await onProvider(replies(resultOf(evidence)));
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(native).not.toHaveBeenCalled();
    } finally {
      native.mockRestore();
    }
  });

  it("leaves the investigation running when the database refuses a citation that does not resolve, so Continue or Cancel remain", async () => {
    const records = storedAs(captured.C17.records);
    const result = structuredClone(resultOf(records));
    result.findings[0] = { ...result.findings[0], cites: ["99999999-9999-4999-8999-999999999999#/items/no_data"] };
    const { answer, finished } = await onProvider(replies(result), {
      records,
      answers: { writeResult: refuse(422, "result_citation_invalid") },
    });
    expect(answer).toMatchObject({
      ok: true,
      data: { outcome: "stopped", reason: "proposal_refused", refusal: "result_citation_invalid", investigation: { status: "running" } },
    });
    // The run ended as an error, with the figures it spent: nothing it proposed is stored.
    expect(finished[0]).toMatchObject({ status: "error", steps: 3, toolCalls: 2 });
  });

  it("stops on a proposal the schema refuses, before any write", async () => {
    const bad = { ...resultOf(evidence), outcome: "shrug" };
    const { answer, calls } = await onProvider(replies(bad));
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "proposal_invalid", investigation: { status: "running" } } });
    expect(calls).not.toContain("result");
  });

  it("stops on a provider that keeps answering 429, as an adapter failure that leaves the investigation running", async () => {
    const { answer, calls, finished } = await onProvider([failure(429, "error-429.json"), failure(429, "error-429.json"), failure(429, "error-429.json")]);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "adapter_failed", investigation: { status: "running" } } });
    expect(calls).not.toContain("result");
    expect(finished[0]).toMatchObject({ status: "error", steps: 1, toolCalls: 0, inputTokens: 0, outputTokens: 0, costMicro: 0 });
  });

  it("stops at its own token cap, as a limit and not an error", async () => {
    const big = json({ ...fixture("reply-calc.json"), usage: { input_tokens: 600_000, output_tokens: 10 } });
    const { answer, finished } = await onProvider([big]);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "budget_tokens" } });
    expect(finished[0]).toMatchObject({ status: "stopped_budget" });
  });

  it("reads only the one view of this investigation, however the model asks", async () => {
    const { answer, reads } = await onProvider([json(fixture("reply-read.json")), json(fixture("reply-with-arguments.json"))]);
    expect(answer).toMatchObject({ ok: true, data: { outcome: "stopped", reason: "tool_refused" } });
    expect(reads.reads).toBe(1);
  });

  it("is named, in the identity it records, with the procedure's version, so a change of the text is visible in the record", () => {
    expect(IDENTITY.harnessVersion).toBe(`1.${PROCEDURE_VERSION}`);
    expect(IDENTITY.modelConfigId).toContain(MODEL_CONFIG_VERSION);
  });
});
