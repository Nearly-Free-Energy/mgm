import { describe, expect, it } from "vitest";
import { createHarness } from "../runner";
import { toolCallsOf, traceEventSchema } from "../trace";
import { CITATION, EVIDENCE_ID, PROPOSAL, SCOPE, options, reads, registry } from "./fixtures";

describe("trace events", () => {
  it("accept the closed kinds", () => {
    for (const event of [
      { kind: "step_start", step: 1 },
      { kind: "tool_call", step: 1, tool: "read_fixture", evidence: [EVIDENCE_ID, CITATION] },
      { kind: "tool_refused", step: 2, reason: "unknown_tool" },
      { kind: "read_refused", step: 2, tool: "read_fixture", code: "not_listed" },
      { kind: "budget_stop", step: 3, budget: "cost" },
      { kind: "aborted", step: 3 },
      { kind: "gate_denied", step: 3 },
      { kind: "adapter_failed", step: 3 },
      { kind: "proposal_invalid", step: 3 },
      { kind: "proposed_result", step: 3 },
    ]) {
      expect(traceEventSchema.safeParse(event).success, JSON.stringify(event)).toBe(true);
    }
  });

  it("carry no free-text field", () => {
    const bad = [
      { kind: "step_start", step: 1, prompt: "a prompt" },
      { kind: "proposed_result", step: 1, text: "what the model said" },
      { kind: "tool_call", step: 1, tool: "Read the operation", evidence: [] },
      { kind: "tool_call", step: 1, tool: "read_fixture", evidence: ["some words about a meter"] },
      { kind: "tool_call", step: 1, tool: "read_fixture", evidence: [], result: { rows: [] } },
      { kind: "tool_refused", step: 1, reason: "the model asked for /api/secret" },
      { kind: "read_refused", step: 1, tool: "read_fixture", code: "free text" },
      { kind: "budget_stop", step: 1, budget: "a sentence" },
      { kind: "adapter_failed", step: 1, message: "Error: bearer abc" },
      { kind: "other", step: 1 },
    ];
    for (const event of bad) expect(traceEventSchema.safeParse(event).success, JSON.stringify(event)).toBe(false);
  });

  it("a run records nothing a model or a tool wrote", async () => {
    const SENTINEL = "SENTINEL-free-text-do-not-record";
    const harness = createHarness({
      registry: registry(),
      reads: reads({ ok: true, rows: [{ note: SENTINEL }], evidenceIds: [CITATION] }),
      model: {
        async next({ step }) {
          const usage = { tokens: 1, cost: 1 };
          return step === 1
            ? { kind: "tool_calls", calls: [{ tool: "read_fixture" }], usage }
            : { kind: "proposal", result: { ...PROPOSAL, note: SENTINEL }, usage };
        },
      },
    });
    const outcome = await harness.run({ scope: SCOPE }, options());
    // The proposal has an extra key, so the run stops without it; either way no text lands in the trace.
    expect(outcome.status).toBe("stopped");
    expect(JSON.stringify(outcome.trace)).not.toContain(SENTINEL);
    for (const event of outcome.trace) expect(traceEventSchema.safeParse(event).success).toBe(true);
    expect(toolCallsOf(outcome.trace)).toEqual(["read_fixture"]);
  });
});
