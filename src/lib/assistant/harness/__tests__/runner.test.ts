import { beforeEach, describe, expect, it, vi } from "vitest";
import { siteDayResultSchema } from "@/lib/operations/site-day-result";
import type { GateCheck, HarnessOutcome, ModelPort, ModelStep, ReadPort } from "../ports";
import { createHarness } from "../runner";
import { scriptedHarness, scriptedModel } from "../scripted";
import { toolCallsOf, traceEventSchema } from "../trace";
import { BUDGETS, CALC_ANSWER, CITATION, FIXTURE_VIEW, PROPOSAL, ROW, SCOPE, allow, calcTool, options, reads, registry } from "./fixtures";

// The harness binds each calculation to its id (../calculations), so a test
// that needs one to answer, or to stall, replaces that module, as only a test can.
const calc = vi.hoisted(() => ({ impl: (() => null) as (rows: readonly unknown[]) => unknown }));
vi.mock("../calculations", () => ({
  CALCULATIONS: { investigate_stored: (rows: readonly unknown[]) => calc.impl(rows) },
}));
beforeEach(() => {
  calc.impl = () => CALC_ANSWER;
});

const USAGE = { tokens: 10, cost: 2 };

/** A model that calls `read_fixture` at every step, never proposing. */
const looping: ModelPort = { next: async () => ({ kind: "tool_calls", calls: [{ tool: "read_fixture" }], usage: USAGE }) };

const stopped = (outcome: HarnessOutcome) => (outcome.status === "stopped" ? outcome.reason : "proposed");

describe("scripted harness", () => {
  it("replays the recorded calls, then returns the supplied proposal", async () => {
    const port = reads();
    const harness = scriptedHarness({ registry: registry(), reads: port }, { calls: ["read_fixture", "investigate_stored"], proposal: PROPOSAL });
    const outcome = await harness.run({ scope: SCOPE }, options());
    expect(outcome.status).toBe("proposed");
    if (outcome.status !== "proposed") return;
    expect(siteDayResultSchema.safeParse(outcome.proposal).success).toBe(true);
    expect(outcome.proposal).toEqual(PROPOSAL);
    expect(toolCallsOf(outcome.trace)).toEqual(["read_fixture", "investigate_stored"]);
    expect(outcome.trace.at(-1)).toEqual({ kind: "proposed_result", step: 3 });
    expect(outcome.usage).toEqual({ modelCalls: 3, toolCalls: 2, tokens: 0, cost: 0 });
    expect(port.targets).toHaveLength(1);
  });

  it("is deterministic: the same script gives the same outcome every time", async () => {
    const script = { calls: ["read_fixture", "investigate_stored"], proposal: PROPOSAL, usagePerStep: USAGE };
    const run = () => scriptedHarness({ registry: registry(), reads: reads() }, script).run({ scope: SCOPE }, options({ now: () => 5 }));
    const [first, second] = [await run(), await run()];
    expect(second).toEqual(first);
    const model = scriptedModel(script);
    const input = { step: 1, tools: [], observations: [] };
    expect(await model.next(input, new AbortController().signal)).toEqual(await model.next(input, new AbortController().signal));
  });

  it("runs a recorded tool-call list from another run's trace", async () => {
    const first = await scriptedHarness({ registry: registry(), reads: reads() }, { calls: ["read_fixture"], proposal: PROPOSAL }).run({ scope: SCOPE }, options());
    const replay = scriptedHarness({ registry: registry(), reads: reads() }, { calls: toolCallsOf(first.trace), proposal: PROPOSAL });
    expect(toolCallsOf((await replay.run({ scope: SCOPE }, options())).trace)).toEqual(["read_fixture"]);
  });

  it("stops a script whose proposal is not a valid result", async () => {
    const bad = { ...PROPOSAL, outcome: "answered" as const, unavailable: PROPOSAL.unavailable };
    const outcome = await scriptedHarness({ registry: registry(), reads: reads() }, { calls: [], proposal: bad }).run({ scope: SCOPE }, options());
    expect(stopped(outcome)).toBe("proposal_invalid");
  });
});

describe("budgets", () => {
  const harness = (reader: ReadPort = reads()) => createHarness({ registry: registry(), reads: reader, model: looping });

  it("stops at the model-call cap before the next call", async () => {
    const outcome = await harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, modelCalls: 3 } }));
    expect(stopped(outcome)).toBe("budget_model_calls");
    expect(outcome.usage.modelCalls).toBe(3);
    expect(outcome.trace.at(-1)).toEqual({ kind: "budget_stop", step: 4, budget: "model_calls" });
  });

  it("stops at the tool-call cap before the next tool call", async () => {
    const port = reads();
    const outcome = await harness(port).run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, toolCalls: 2 } }));
    expect(stopped(outcome)).toBe("budget_tool_calls");
    expect(outcome.usage.toolCalls).toBe(2);
    expect(port.targets).toHaveLength(2);
  });

  it("stops when the wall clock runs out", async () => {
    let t = 0;
    const outcome = await harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, wallClockMs: 100 }, now: () => (t += 30) }));
    expect(stopped(outcome)).toBe("budget_wall_clock");
  });

  it("runs with a fractional wall-clock cap or clock, and with a cap too large for a timer, instead of rejecting", async () => {
    // AbortSignal.timeout throws RangeError for a fractional or oversized delay.
    await expect(harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, wallClockMs: 100.5 } }))).resolves.toHaveProperty("status");
    let t = 0.25;
    const fractional = await harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, wallClockMs: 100 }, now: () => (t += 30.4) }));
    expect(stopped(fractional)).toBe("budget_wall_clock");
    await expect(harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, wallClockMs: 1e12 } }))).resolves.toHaveProperty("status");
  });

  it("does not let a cap above a signed 32-bit timer overflow into an immediate wall-clock stop", async () => {
    // A timer longer than 2**31-1 ms fires after about a millisecond, which would end the run at once.
    const warnings: string[] = [];
    const onWarning = (warning: Error) => warnings.push(warning.name);
    process.on("warning", onWarning);
    try {
      for (const wallClockMs of [2 ** 31, 2 ** 32 - 1, Number.MAX_SAFE_INTEGER]) {
        const outcome = await harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, wallClockMs } }));
        expect(stopped(outcome)).not.toBe("budget_wall_clock");
      }
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off("warning", onWarning);
    }
    expect(warnings).not.toContain("TimeoutOverflowWarning");
  });

  it("stops at the token cap, and discards a step that overspends it", async () => {
    const outcome = await harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, tokens: 25 } }));
    expect(stopped(outcome)).toBe("budget_tokens");
    expect(outcome.usage.tokens).toBe(30);
    // The third step overspent (30 > 25), so its call was not run.
    expect(outcome.usage.toolCalls).toBe(2);
  });

  it("stops at the cost cap", async () => {
    const outcome = await harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, cost: 5 } }));
    expect(stopped(outcome)).toBe("budget_cost");
  });

  it("does not take a proposal from a step that overspent", async () => {
    const model = scriptedModel({ calls: [], proposal: PROPOSAL, usagePerStep: { tokens: 100, cost: 0 } });
    const outcome = await createHarness({ registry: registry(), reads: reads(), model }).run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, tokens: 50 } }));
    expect(stopped(outcome)).toBe("budget_tokens");
  });

  it("makes no model call at all under a zero cap", async () => {
    const next = vi.fn();
    const outcome = await createHarness({ registry: registry(), reads: reads(), model: { next } }).run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, modelCalls: 0 } }));
    expect(stopped(outcome)).toBe("budget_model_calls");
    expect(next).not.toHaveBeenCalled();
  });

  it("refuses caps that are not numbers of at least zero", async () => {
    for (const bad of [{ modelCalls: -1 }, { toolCalls: 1.5 }, { cost: Number.NaN }, { wallClockMs: Number.POSITIVE_INFINITY }]) {
      await expect(harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, ...bad } }))).rejects.toBeInstanceOf(RangeError);
    }
  });

  it("refuses a cap that is left out, since a missing cap would be no limit", async () => {
    for (const name of Object.keys(BUDGETS)) {
      const rest = Object.fromEntries(Object.entries(BUDGETS).filter(([key]) => key !== name));
      await expect(harness().run({ scope: SCOPE }, options({ budgets: rest as typeof BUDGETS })), name).rejects.toBeInstanceOf(RangeError);
    }
    await expect(harness().run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, tokens: undefined } as unknown as typeof BUDGETS }))).rejects.toBeInstanceOf(RangeError);
  });

  it("refuses a scope that is not two ids", async () => {
    await expect(harness().run({ scope: { ...SCOPE, operationId: "/api/x" } }, options())).rejects.toBeInstanceOf(TypeError);
  });

  it("counts the usage a failed step's error carries (a billed reply that is not used), and stops as an adapter failure", async () => {
    const billed = Object.assign(new Error("refused"), { usage: { tokens: 2100, cost: 0.5, outputTokens: 100 } });
    const model: ModelPort = { next: async () => { throw billed; } };
    const outcome = await createHarness({ registry: registry(), reads: reads(), model }).run({ scope: SCOPE }, options());
    expect(stopped(outcome)).toBe("adapter_failed");
    expect(outcome.usage).toMatchObject({ modelCalls: 1, tokens: 2100, cost: 0.5, outputTokens: 100 });
  });

  it("counts nothing from a failed step's error whose usage is malformed", async () => {
    const model: ModelPort = { next: async () => { throw Object.assign(new Error("x"), { usage: { tokens: -5, cost: 0 } }); } };
    const outcome = await createHarness({ registry: registry(), reads: reads(), model }).run({ scope: SCOPE }, options());
    expect(stopped(outcome)).toBe("adapter_failed");
    expect(outcome.usage).toMatchObject({ tokens: 0, cost: 0 });
  });

  it("counts usage that a model reports wrongly as an adapter failure", async () => {
    const model: ModelPort = { next: async () => ({ kind: "tool_calls", calls: [], usage: { tokens: -1, cost: 0 } }) };
    const outcome = await createHarness({ registry: registry(), reads: reads(), model }).run({ scope: SCOPE }, options());
    expect(stopped(outcome)).toBe("adapter_failed");
  });
});

describe("a model's reported output tokens", () => {
  const withOutput = (usage: { tokens: number; cost: number; outputTokens?: number }): ModelPort => ({
    next: async ({ step }) => (step === 1 ? { kind: "tool_calls", calls: [{ tool: "read_fixture" }], usage } : { kind: "proposal", result: PROPOSAL, usage }),
  });
  const run = (model: ModelPort) => createHarness({ registry: registry(), reads: reads(), model }).run({ scope: SCOPE }, options());

  it("are added up as a part of the tokens, and left out of the usage when no step reports them", async () => {
    const outcome = await run(withOutput({ tokens: 100, cost: 0, outputTokens: 30 }));
    expect(outcome.usage).toEqual({ modelCalls: 2, toolCalls: 1, tokens: 200, cost: 0, outputTokens: 60 });
    const plain = await run(withOutput({ tokens: 100, cost: 0 }));
    expect("outputTokens" in plain.usage).toBe(false);
  });

  it("are an adapter failure when they are not a count, or past the tokens they are part of", async () => {
    for (const outputTokens of [-1, Number.NaN, 101, "5" as unknown as number]) {
      expect(stopped(await run(withOutput({ tokens: 100, cost: 0, outputTokens }))), String(outputTokens)).toBe("adapter_failed");
    }
  });
});

describe("the wall clock a model is told it has left", () => {
  it("is the cap less the time already spent, at each call", async () => {
    let clock = 1_000;
    const seen: (number | undefined)[] = [];
    const model: ModelPort = {
      next: async ({ step, remainingMs }) => {
        seen.push(remainingMs);
        clock += 4_000;
        return step === 1 ? { kind: "tool_calls", calls: [{ tool: "read_fixture" }], usage: USAGE } : { kind: "proposal", result: PROPOSAL, usage: USAGE };
      },
    };
    await createHarness({ registry: registry(), reads: reads(), model }).run(
      { scope: SCOPE },
      options({ budgets: { ...BUDGETS, wallClockMs: 10_000 }, now: () => clock }),
    );
    expect(seen).toEqual([10_000, 6_000]);
  });
});

describe("abort", () => {
  it("stops before the first step when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const next = vi.fn();
    const outcome = await createHarness({ registry: registry(), reads: reads(), model: { next } }).run({ scope: SCOPE }, options({ signal: controller.signal }));
    expect(stopped(outcome)).toBe("aborted");
    expect(next).not.toHaveBeenCalled();
    expect(outcome.trace).toEqual([{ kind: "aborted", step: 1 }]);
  });

  it("stops mid-step: a step that finishes after the abort is discarded, with no tool run", async () => {
    const controller = new AbortController();
    const port = reads();
    const model: ModelPort = {
      async next(): Promise<ModelStep> {
        controller.abort();
        return { kind: "tool_calls", calls: [{ tool: "read_fixture" }], usage: USAGE };
      },
    };
    const outcome = await createHarness({ registry: registry(), reads: port, model }).run({ scope: SCOPE }, options({ signal: controller.signal }));
    expect(stopped(outcome)).toBe("aborted");
    expect(port.targets).toHaveLength(0);
  });

  it("stops between two tool calls of one step", async () => {
    const controller = new AbortController();
    const port: ReadPort = {
      async read() {
        controller.abort();
        return { ok: true, rows: [ROW], evidenceIds: [CITATION] };
      },
    };
    const model: ModelPort = {
      next: async () => ({ kind: "tool_calls", calls: [{ tool: "read_fixture" }, { tool: "read_fixture" }], usage: USAGE }),
    };
    const outcome = await createHarness({ registry: registry(), reads: port, model }).run({ scope: SCOPE }, options({ signal: controller.signal }));
    expect(stopped(outcome)).toBe("aborted");
    expect(outcome.usage.toolCalls).toBe(1);
  });

  it("passes the abort on to the port a read is waiting on", async () => {
    const controller = new AbortController();
    const port: ReadPort = {
      read: (_target, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
          controller.abort();
        }),
    };
    const outcome = await createHarness({ registry: registry(), reads: port, model: looping }).run({ scope: SCOPE }, options({ signal: controller.signal }));
    expect(stopped(outcome)).toBe("aborted");
  });
});

describe("gate check", () => {
  it("is asked before every model call", async () => {
    const gate = vi.fn<GateCheck>(() => "allow");
    await scriptedHarness({ registry: registry(), reads: reads() }, { calls: ["read_fixture"], proposal: PROPOSAL }).run({ scope: SCOPE }, options({ gate }));
    expect(gate.mock.calls.map(([step]) => step)).toEqual([1, 2]);
  });

  it("stops the run before the next model call when it denies mid-run", async () => {
    const next = vi.fn(looping.next);
    const gate: GateCheck = (step) => (step >= 3 ? "deny" : "allow");
    const outcome = await createHarness({ registry: registry(), reads: reads(), model: { next } }).run({ scope: SCOPE }, options({ gate }));
    expect(stopped(outcome)).toBe("gate_denied");
    expect(next).toHaveBeenCalledTimes(2);
    expect(outcome.trace.at(-1)).toEqual({ kind: "gate_denied", step: 3 });
  });

  it("treats a check that throws or rejects as a deny", async () => {
    for (const gate of [
      (() => {
        throw new Error("gate unavailable");
      }) as GateCheck,
      (async () => {
        throw new Error("gate unavailable");
      }) as GateCheck,
    ]) {
      const next = vi.fn();
      const outcome = await createHarness({ registry: registry(), reads: reads(), model: { next } }).run({ scope: SCOPE }, options({ gate }));
      expect(stopped(outcome)).toBe("gate_denied");
      expect(next).not.toHaveBeenCalled();
    }
  });
});

describe("tool calls", () => {
  const callWith = (call: { tool: string; args?: unknown }) => {
    const port = reads();
    const model: ModelPort = { next: async () => ({ kind: "tool_calls", calls: [call], usage: USAGE }) };
    return { port, run: () => createHarness({ registry: registry(), reads: port, model }).run({ scope: SCOPE }, options()) };
  };

  it("builds the read target from the tool and the run's scope", async () => {
    const { port, run } = callWith({ tool: "read_fixture" });
    await run();
    expect(port.targets[0]).toEqual({ view: FIXTURE_VIEW, params: { microgridId: SCOPE.microgridId, operationId: SCOPE.operationId } });
  });

  it("refuses a model-supplied path, view id or href before the port is called", async () => {
    for (const args of [
      { path: "/api/microgrids/other/anything" },
      { view: "billing.period-review" },
      { href: "/microgrids/other" },
      { operationId: "99999999-9999-4999-8999-999999999999" },
      "/some/path",
      ["x"],
    ]) {
      const { port, run } = callWith({ tool: "read_fixture", args });
      const outcome = await run();
      expect(stopped(outcome), JSON.stringify(args)).toBe("tool_refused");
      expect(outcome.trace.at(-1)).toEqual({ kind: "tool_refused", step: 1, reason: "arguments_not_accepted" });
      expect(port.targets).toHaveLength(0);
    }
  });

  it("accepts a call whose arguments are empty", async () => {
    for (const args of [undefined, null, {}]) {
      const { port, run } = callWith({ tool: "read_fixture", args });
      await run();
      expect(port.targets.length, String(args)).toBeGreaterThan(0);
    }
  });

  it("refuses another view's id, or a path, named as a tool, before the port is called", async () => {
    for (const tool of ["billing.period-review", FIXTURE_VIEW, "/api/microgrids/x", "operations.investigation", "", "__proto__"]) {
      const { port, run } = callWith({ tool });
      const outcome = await run();
      expect(stopped(outcome), tool).toBe("tool_refused");
      expect(outcome.trace.at(-1)).toEqual({ kind: "tool_refused", step: 1, reason: "unknown_tool" });
      expect(port.targets).toHaveLength(0);
    }
  });

  it("stops on a refused read with the closed code and records nothing else", async () => {
    const refusing: ReadPort = { read: async () => ({ ok: false, code: "assistant_disabled" }) };
    const outcome = await createHarness({ registry: registry(), reads: refusing, model: looping }).run({ scope: SCOPE }, options());
    expect(stopped(outcome)).toBe("read_refused");
    expect(outcome.trace.at(-1)).toEqual({ kind: "read_refused", step: 1, tool: "read_fixture", code: "assistant_disabled" });
  });

  it("stops when a port throws, without recording its message", async () => {
    const broken: ReadPort = {
      read: async () => {
        throw new Error("SECRET connection string");
      },
    };
    const outcome = await createHarness({ registry: registry(), reads: broken, model: looping }).run({ scope: SCOPE }, options());
    expect(stopped(outcome)).toBe("adapter_failed");
    expect(JSON.stringify(outcome)).not.toContain("SECRET");
  });

  it("stops when an answer's evidence ids are not evidence ids", async () => {
    const odd = reads({ ok: true, rows: [ROW], evidenceIds: ["free text about a meter"] });
    const outcome = await createHarness({ registry: registry(), reads: odd, model: looping }).run({ scope: SCOPE }, options());
    expect(stopped(outcome)).toBe("adapter_failed");
  });
});

describe("the calculation", () => {
  it("receives the rows this run's reads returned, and nothing else", async () => {
    const run = vi.fn<(rows: readonly unknown[]) => typeof CALC_ANSWER>(() => CALC_ANSWER);
    calc.impl = (rows) => run(rows);
    const rowsA = [{ n: 1 }, { n: 2 }];
    const rowsB = [{ n: 3 }];
    let call = 0;
    const port: ReadPort = { read: async () => ({ ok: true, rows: call++ === 0 ? rowsA : rowsB, evidenceIds: [CITATION] }) };
    const outcome = await scriptedHarness(
      { registry: registry([{ kind: "view-read", id: "read_fixture", view: FIXTURE_VIEW, params: { operationId: "operationId" } }, calcTool()]), reads: port },
      { calls: ["investigate_stored", "read_fixture", "read_fixture", "investigate_stored"], proposal: PROPOSAL },
    ).run({ scope: SCOPE }, options());
    expect(outcome.status).toBe("proposed");
    expect(run.mock.calls).toEqual([[[]], [[...rowsA, ...rowsB]]]);
    // One argument, never a scope, an id or a port.
    expect(run.mock.calls.every((args) => args.length === 1)).toBe(true);
  });

  it("does not see another run's rows", async () => {
    const run = vi.fn<(rows: readonly unknown[]) => typeof CALC_ANSWER>(() => CALC_ANSWER);
    calc.impl = (rows) => run(rows);
    const tools = registry([{ kind: "view-read", id: "read_fixture", view: FIXTURE_VIEW, params: {} }, calcTool()]);
    const harness = scriptedHarness({ registry: tools, reads: reads() }, { calls: ["read_fixture"], proposal: PROPOSAL });
    await harness.run({ scope: SCOPE }, options());
    await scriptedHarness({ registry: tools, reads: reads() }, { calls: ["investigate_stored"], proposal: PROPOSAL }).run({ scope: SCOPE }, options());
    expect(run).toHaveBeenCalledWith([]);
  });

  it("records its evidence pointers in the trace and shows its answer to the model", async () => {
    const seen: unknown[] = [];
    const model: ModelPort = {
      async next({ step, observations }) {
        seen.push(observations);
        return step === 1 ? { kind: "tool_calls", calls: [{ tool: "investigate_stored" }], usage: USAGE } : { kind: "proposal", result: PROPOSAL, usage: USAGE };
      },
    };
    const outcome = await createHarness({ registry: registry(), reads: reads(), model }).run({ scope: SCOPE }, options({ gate: allow }));
    expect(outcome.trace).toContainEqual({ kind: "tool_call", step: 1, tool: "investigate_stored", evidence: [CITATION] });
    expect(seen[1]).toEqual([{ tool: "investigate_stored", answer: CALC_ANSWER }]);
    for (const event of outcome.trace) expect(traceEventSchema.safeParse(event).success).toBe(true);
  });
});

const hangs = <T>(): Promise<T> => new Promise<T>(() => {});

describe("a port that ignores its signal", () => {
  it("is cut short by the caller's abort, whichever port it is", async () => {
    const never: ReadPort = { read: () => hangs() };
    const cases: [string, Parameters<typeof createHarness>[0], GateCheck | undefined][] = [
      ["model", { registry: registry(), reads: reads(), model: { next: () => hangs() } }, undefined],
      ["read", { registry: registry(), reads: never, model: looping }, undefined],
      ["calculation", { registry: registry(), reads: reads(), model: { next: async () => ({ kind: "tool_calls", calls: [{ tool: "investigate_stored" }], usage: USAGE }) } }, undefined],
      ["gate", { registry: registry(), reads: reads(), model: looping }, () => hangs<"allow">()],
    ];
    for (const [name, deps, gate] of cases) {
      calc.impl = name === "calculation" ? () => hangs() : () => CALC_ANSWER;
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 20);
      const outcome = await createHarness(deps).run({ scope: SCOPE }, options({ signal: controller.signal, ...(gate ? { gate } : {}) }));
      expect(stopped(outcome), name).toBe("aborted");
    }
  });

  it("is cut short when the wall clock runs out, whichever port it is", async () => {
    const cases: [string, Parameters<typeof createHarness>[0], GateCheck | undefined][] = [
      ["model", { registry: registry(), reads: reads(), model: { next: () => hangs() } }, undefined],
      ["read", { registry: registry(), reads: { read: () => hangs() }, model: looping }, undefined],
      ["calculation", { registry: registry(), reads: reads(), model: { next: async () => ({ kind: "tool_calls", calls: [{ tool: "investigate_stored" }], usage: USAGE }) } }, undefined],
      ["gate", { registry: registry(), reads: reads(), model: looping }, () => hangs<"allow">()],
    ];
    for (const [name, deps, gate] of cases) {
      calc.impl = name === "calculation" ? () => hangs() : () => CALC_ANSWER;
      const outcome = await createHarness(deps).run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, wallClockMs: 40 }, ...(gate ? { gate } : {}) }));
      expect(stopped(outcome), name).toBe("budget_wall_clock");
      expect(outcome.trace.at(-1)).toMatchObject({ kind: "budget_stop", budget: "wall_clock" });
    }
  });

  it("does not call a gate that cooperates a gate_denied when the caller aborted it", async () => {
    const controller = new AbortController();
    const gate: GateCheck = (_step, callSignal) =>
      new Promise((_resolve, reject) => {
        callSignal.addEventListener("abort", () => reject(new Error("cancelled")));
        controller.abort();
      });
    const outcome = await createHarness({ registry: registry(), reads: reads(), model: looping }).run({ scope: SCOPE }, options({ signal: controller.signal, gate }));
    expect(stopped(outcome)).toBe("aborted");
  });

  it("does not call a gate that cooperates a gate_denied when the wall clock ended it", async () => {
    const gate: GateCheck = (_step, callSignal) =>
      new Promise((_resolve, reject) => {
        callSignal.addEventListener("abort", () => reject(new Error("timed out")));
      });
    const outcome = await createHarness({ registry: registry(), reads: reads(), model: looping }).run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, wallClockMs: 30 }, gate }));
    expect(stopped(outcome)).toBe("budget_wall_clock");
  });

  it("still treats a gate that says no, or throws on its own, as a deny", async () => {
    for (const gate of [(() => "deny") as GateCheck, (async () => { throw new Error("down"); }) as GateCheck]) {
      const outcome = await createHarness({ registry: registry(), reads: reads(), model: looping }).run({ scope: SCOPE }, options({ gate }));
      expect(stopped(outcome)).toBe("gate_denied");
    }
  });
});

describe("a port's answer that is not the shape it promises", () => {
  const run = (reader: unknown) => createHarness({ registry: registry(), reads: { read: async () => reader } as unknown as ReadPort, model: looping }).run({ scope: SCOPE }, options());

  it("stops a read answer that is missing, not an object, or has no rows, as adapter_failed", async () => {
    for (const answer of [undefined, null, "ok", 7, [], {}, { ok: true }, { ok: true, evidenceIds: [] }, { ok: true, rows: "x", evidenceIds: [] }, { ok: true, rows: [1], evidenceIds: [] }, { ok: true, rows: [null], evidenceIds: [] }, { ok: true, rows: [[]], evidenceIds: [] }, { ok: true, rows: [ROW] }, { ok: true, rows: [ROW], evidenceIds: "x" }]) {
      const outcome = await run(answer);
      expect(stopped(outcome), JSON.stringify(answer)).toBe("adapter_failed");
      expect(outcome.trace.at(-1)).toEqual({ kind: "adapter_failed", step: 1 });
    }
  });

  it("stops a refusal whose code is not a closed code, and records no free text", async () => {
    const outcome = await run({ ok: false, code: "customer Jane's meter is broken" });
    expect(stopped(outcome)).toBe("adapter_failed");
    expect(JSON.stringify(outcome)).not.toContain("Jane");
    for (const event of outcome.trace) expect(traceEventSchema.safeParse(event).success).toBe(true);
    expect(stopped(await run({ ok: false }))).toBe("adapter_failed");
  });

  it("stops a calculation answer that is missing or has no evidence ids", async () => {
    const model: ModelPort = { next: async () => ({ kind: "tool_calls", calls: [{ tool: "investigate_stored" }], usage: USAGE }) };
    for (const answer of [undefined, null, 3, {}, { output: 1 }, { output: 1, evidenceIds: "x" }]) {
      calc.impl = () => answer;
      const outcome = await createHarness({ registry: registry(), reads: reads(), model }).run({ scope: SCOPE }, options());
      expect(stopped(outcome), JSON.stringify(answer)).toBe("adapter_failed");
    }
  });

  it("takes a very large rows array without overflowing the stack", async () => {
    const rows = Array.from({ length: 300_000 }, () => ROW);
    const outcome = await createHarness({ registry: registry(), reads: reads({ ok: true, rows, evidenceIds: [CITATION] }), model: looping }).run({ scope: SCOPE }, options({ budgets: { ...BUDGETS, toolCalls: 1 } }));
    expect(stopped(outcome)).toBe("budget_tool_calls");
  });
});
