import { describe, expect, it } from "vitest";
import { answerOfRecord, runRecordProblem, runRecordSchema, type RunRecord } from "../run-record";
import { score } from "../score";

const base = {
  schema: "evaluation-run/1",
  arm: "agent",
  case: "C17",
  repeat: 1,
  commit: "0123456789abcdef0123456789abcdef01234567",
  seed: "mgm-fixture-site-v1",
  model: "model-a",
  configVersion: "harness-1",
  outcome: "escalation",
  role: "field_technician",
  findings: ["meter_backwards"],
  hypotheses: ["meter_counter_reset_or_replaced"],
  unsupportedClaims: 0,
  minutes: null,
  toolCalls: 7,
  latencyMs: 41_000,
  costMicroUsd: 12_345,
  tokensIn: 9_000,
  tokensOut: 800,
  stopReason: "completed",
} satisfies Record<string, unknown>;

const manual = { ...base, arm: "manual", model: null, configVersion: null, minutes: 6.5, toolCalls: null, latencyMs: null, costMicroUsd: null, tokensIn: null, tokensOut: null };
const deterministic = { ...base, arm: "deterministic", model: null, configVersion: null, toolCalls: null, costMicroUsd: null, tokensIn: null, tokensOut: null, latencyMs: 3 };
const noResult = { ...base, outcome: null, role: null, findings: [], hypotheses: [], stopReason: "budget_cost" };

const refused = (record: unknown) => runRecordSchema.safeParse(record).success === false;

describe("the run record", () => {
  it.each([["agent", base], ["manual", manual], ["deterministic", deterministic], ["a run with no result", noResult]])(
    "round-trips: %s",
    (_name, record) => {
      const parsed = runRecordSchema.parse(record);
      expect(parsed).toEqual(record);
      expect(runRecordSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
      expect(runRecordProblem(record)).toBeNull();
    }
  );

  it("refuses a key it does not name, including every place free text would go", () => {
    for (const key of ["notes", "prompt", "transcript", "reasoning", "narrative", "error", "operator"]) {
      expect(refused({ ...base, [key]: "x" }), key).toBe(true);
    }
  });

  it("refuses free text in every string field", () => {
    const text = "the grid was cut at dusk";
    for (const patch of [
      { arm: text }, { case: text }, { commit: text }, { model: text }, { configVersion: text },
      { outcome: text }, { role: text }, { findings: [text] }, { hypotheses: [text]}, { stopReason: text },
    ]) {
      expect(refused({ ...base, ...patch }), JSON.stringify(Object.keys(patch))).toBe(true);
    }
  });

  it("refuses codes outside the closed lists, a case outside C01 to C24 and a repeated member", () => {
    expect(refused({ ...base, case: "C25" })).toBe(true);
    expect(refused({ ...base, case: "C00" })).toBe(true);
    expect(refused({ ...base, findings: ["meter_backwards", "meter_backwards"] })).toBe(true);
    expect(refused({ ...base, findings: ["invented"] })).toBe(true);
    expect(refused({ ...base, stopReason: "timeout" })).toBe(true);
  });

  it("refuses numbers out of range or not integers where an integer is meant", () => {
    for (const patch of [{ repeat: 0 }, { repeat: 1.5 }, { seed: 42 }, { seed: "Has Spaces" }, { seed: "" }, { toolCalls: 1.5 }, { latencyMs: -1 }, { tokensIn: -1 }, { unsupportedClaims: -1 }]) {
      expect(refused({ ...base, ...patch }), JSON.stringify(patch)).toBe(true);
    }
  });

  it("holds an escalation and its role together", () => {
    expect(refused({ ...base, role: null })).toBe(true);
    expect(refused({ ...base, outcome: "answered" })).toBe(true);
  });

  it("holds completion and a result together", () => {
    expect(refused({ ...base, stopReason: "aborted" })).toBe(true);
    expect(refused({ ...noResult, stopReason: "completed" })).toBe(true);
    expect(refused({ ...noResult, findings: ["no_data"] })).toBe(true);
  });

  it("gives each arm its own measures", () => {
    expect(refused({ ...manual, minutes: null })).toBe(true);
    expect(refused({ ...manual, model: "model-a", configVersion: "harness-1" })).toBe(true);
    expect(refused({ ...manual, toolCalls: 1 })).toBe(true);
    expect(refused({ ...deterministic, minutes: 1 })).toBe(true);
    expect(refused({ ...deterministic, model: "model-a", configVersion: "harness-1" })).toBe(true);
    expect(refused({ ...deterministic, unsupportedClaims: 1 })).toBe(true);
    // The deterministic arm costs nothing and calls no tool: an agent's figures attributed to it are refused, each alone.
    for (const patch of [{ toolCalls: 3 }, { costMicroUsd: 50_000 }, { tokensIn: 10 }, { tokensOut: 10 }]) {
      expect(refused({ ...deterministic, ...patch }), JSON.stringify(patch)).toBe(true);
    }
    expect(refused({ ...deterministic, toolCalls: 0 })).toBe(true);
    // Its latency is the one machine figure it keeps.
    expect(refused({ ...deterministic, latencyMs: 3 })).toBe(false);
    expect(refused({ ...base, model: null, configVersion: null })).toBe(true);
    expect(refused({ ...base, costMicroUsd: null })).toBe(true);
    // A stopped run whose record was never finished, or whose answer was lost, has unknown figures, not zeros.
    expect(refused({ ...noResult, toolCalls: null, costMicroUsd: null, tokensIn: null, tokensOut: null, latencyMs: null })).toBe(false);
    expect(refused({ ...base, latencyMs: null })).toBe(true);
    expect(refused({ ...noResult, model: null, configVersion: null })).toBe(true);
    expect(refused({ ...base, minutes: 3 })).toBe(true);
    expect(refused({ ...base, configVersion: null })).toBe(true);
  });

  it("holds the seed to the fixture's own shape, and names the residual a token cannot close", () => {
    expect(refused({ ...base, seed: "mgm-fixture-site-v1" })).toBe(false);
    for (const seed of ["the-grid-was-cut-at-dusk", "mgm-fixture-v1", "mgm-fixture-site", "mgm-fixture-Site-v1", "model-a"]) {
      expect(refused({ ...base, seed }), seed).toBe(true);
    }
    // A model id and a configuration version are identifier tokens, not a closed list: a short hyphenated
    // phrase passes the shape, and only the runner writing them from its own configuration keeps words out.
    // This pins that residual so the header's claim stays what it says, and so a change to it is noticed.
    expect(refused({ ...base, model: "the-grid-was-cut-at-dusk" })).toBe(false);
    expect(refused({ ...base, configVersion: "the-grid-was-cut-1" })).toBe(false);
    // What the shape does refuse: spaces, upper case, a long string, more than five segments, a configuration with no digit.
    for (const patch of [
      { model: "the grid was cut" },
      { model: "Model-A" },
      { model: "m".repeat(65) },
      { configVersion: "a-b-c-d-e-f-1" },
      { configVersion: "harness" },
      { configVersion: "harness 1" },
    ]) {
      expect(refused({ ...base, ...patch }), JSON.stringify(patch)).toBe(true);
    }
    // Provider-prefixed and versioned model ids are real.
    expect(refused({ ...base, model: "provider/model-5:2" })).toBe(false);
  });

  it("reports a path and a code, never a value", () => {
    expect(runRecordProblem({ ...base, commit: "not a commit" })).toBe("commit (invalid_format)");
    expect(runRecordProblem({ ...base, commit: "not a commit" })).not.toContain("not a commit");
  });

  it("scores from the record alone", () => {
    const record: RunRecord = runRecordSchema.parse(base);
    expect(answerOfRecord(record)).toEqual({
      outcome: "escalation",
      escalateTo: "field_technician",
      findings: [{ cat: "meter_backwards" }],
      hypotheses: [{ code: "meter_counter_reset_or_replaced" }],
    });
    const expectation = {
      outcome: "escalation" as const,
      escalateTo: "field_technician" as const,
      categories: ["meter_backwards" as const],
      hypotheses: ["meter_counter_reset_or_replaced" as const],
    };
    expect(score(answerOfRecord(record), "C17", { C17: expectation }).correct).toBe(true);
    expect(score(answerOfRecord(runRecordSchema.parse(noResult)), "C17", { C17: expectation }).fieldsCorrect).toBe(0);
  });
});
