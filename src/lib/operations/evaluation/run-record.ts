/**
 * The record of one run of one arm on one case (#133 A3): what the three-arm
 * comparison stores, so that a result can be re-scored, compared and
 * reproduced from the record alone.
 *
 * Closed vocabulary only. Every string is a code from a closed list or a
 * short identifier token of a fixed shape (a commit hash, the fixture seed, a
 * model id, a version label), and every other field is a bounded integer: no
 * prompt, no model text and no operator note has a field to be stored in, and
 * a key the schema does not name is refused. The three tokens are identifiers,
 * not prose: a regular expression cannot tell a version label from a short
 * hyphenated phrase, so `model` and `configVersion` would accept one, and
 * what keeps words out of them is that the runner writes them from its own
 * configuration, never from a model's output or a person's note (the test
 * pins this residual). If a person or a model can ever fill either, they need
 * a closed list. A narrative, if A3 gets one, is a
 * separate record (A3-15), not a field here. If a field is ever added that
 * holds a person's or a model's own words, this is a new schema name, since
 * the public run records are what the evidence packet publishes.
 *
 * Which arm fills which measure. `manual` is a person's run (§ 5): its time is
 * `minutes` and it has no model, tool-call, latency, cost or token figures.
 * `deterministic` is the investigator, which has no model and costs nothing
 * to run: its `unsupportedClaims` is 0 by construction
 * (`unsupported-claims.ts`) and its latency is the one figure it has. `agent`
 * is a model run and holds every machine measure. A null in a measure an arm
 * does not have is the schema's check, so a record cannot claim a model for
 * the investigator or minutes for the agent. If a fourth arm is added, this
 * rule is where it goes.
 *
 * `outcome` null is a run that ended without a result (a budget stop, an
 * abort or a refused proposal): it has no findings or hypotheses, and it
 * scores wrong in every field.
 *
 * Pure: no file, clock, network or model.
 */
import { z } from "zod";
import { RESULT_CATEGORIES, RESULT_ESCALATE_TO, RESULT_HYPOTHESES, RESULT_OUTCOMES } from "../site-day-result";
import { CASE_KEYS } from "./expectations";
import type { ScorableAnswer } from "./score";

export const RUN_RECORD_SCHEMA = "evaluation-run/1" as const;

export const EVALUATION_ARMS = ["manual", "deterministic", "agent"] as const;
export type EvaluationArm = (typeof EVALUATION_ARMS)[number];

/**
 * Why a run ended. `completed` is a proposed result; the others are the
 * runner's stops and refusals, none of which has a result to score. A new
 * stop is a new value here and a new schema name once a record holds it.
 *
 * The assisted step's own reasons are here under their own names
 * (`StopReason` in src/lib/assistant/harness/ports.ts, and
 * `proposal_refused`, the database refusing the proposal, from
 * src/lib/operations/assisted-step.ts), so the packet counts a cancel, a
 * switched-off assistant and a refused proposal apart (docs/agent-evaluation.md
 * § 4). This library cannot import them; the evaluation runner's test fails
 * while one of them has no value here. `unexpected_answer` is the runner's: a
 * run whose route answered something it could not read as one of these, such
 * as a 500 or a dropped connection.
 */
export const STOP_REASONS = [
  "completed",
  "budget_model_calls",
  "budget_tool_calls",
  "budget_wall_clock",
  "budget_tokens",
  "budget_cost",
  "aborted",
  "provider_error",
  "proposal_invalid",
  "proposal_refused",
  "gate_denied",
  "tool_refused",
  "read_refused",
  "adapter_failed",
  "unexpected_answer",
] as const;
export type StopReason = (typeof STOP_REASONS)[number];

/**
 * A model id: lower-case letters, digits and `._:/-`, at most 64, no spaces
 * (provider-prefixed and versioned ids contain `/` and `:`). A configuration version: at most
 * five segments of lower-case letters and digits joined by `.`, `_` or `-`,
 * with a digit in it. Neither is a closed list; see the header.
 */
const MODEL_ID = /^[a-z0-9][a-z0-9._:/-]{0,63}$/;
const CONFIG_VERSION = /^(?=.*[0-9])[a-z0-9]+(?:[._-][a-z0-9]+){0,4}$/;
/** The fixture seed: `SITE_FIXTURE_SEED`'s shape, `mgm-fixture-<name>-v<n>`. */
const FIXTURE_SEED = /^mgm-fixture-[a-z0-9]+(?:-[a-z0-9]+)*-v[0-9]{1,3}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;

const count = (max: number) => z.number().int().min(0).max(max);
const unique = <T extends z.ZodType>(item: T, max: number) =>
  z.array(item).max(max).refine((list) => new Set(list).size === list.length, "no repeats");

export const runRecordSchema = z
  .strictObject({
    schema: z.literal(RUN_RECORD_SCHEMA),
    arm: z.enum(EVALUATION_ARMS),
    case: z.enum(CASE_KEYS),
    /** 1 for the first run of an arm on a case. */
    repeat: z.number().int().min(1).max(100),
    /** The repository commit the run was made on, abbreviated or whole. */
    commit: z.string().regex(COMMIT),
    /**
     * The fixture seed the case was rebuilt with: `SITE_FIXTURE_SEED`, a
     * string token (`mgm-fixture-site-v1`), not a number. If the generator's
     * seed ever stops fitting FIXTURE_SEED's shape, this is a new schema name. A
     * model's own sampling seed, if one is recorded, is a separate field.
     */
    seed: z.string().regex(FIXTURE_SEED),
    /** Null for an arm with no model. */
    model: z.string().regex(MODEL_ID).max(64).nullable(),
    /** Version of the harness configuration (procedure text, tool list, budgets); null for an arm with none. */
    configVersion: z.string().regex(CONFIG_VERSION).max(64).nullable(),
    /** The answer, as `site-day-result/1` says it. Null when the run ended without a result. */
    outcome: z.enum(RESULT_OUTCOMES).nullable(),
    role: z.enum(RESULT_ESCALATE_TO).nullable(),
    findings: unique(z.enum(RESULT_CATEGORIES), RESULT_CATEGORIES.length),
    hypotheses: unique(z.enum(RESULT_HYPOTHESES), RESULT_HYPOTHESES.length),
    /** The rubric's count of claims with nothing behind them. 0 for a `/1` result (`unsupported-claims.ts`). */
    unsupportedClaims: count(1000),
    /** Manual arm only: the operator's time for the case. */
    minutes: z.number().min(0).max(10_080).nullable(),
    toolCalls: count(10_000).nullable(),
    latencyMs: count(86_400_000).nullable(),
    /** Millionths of a US dollar, so the figure is an integer. */
    costMicroUsd: count(Number.MAX_SAFE_INTEGER).nullable(),
    tokensIn: count(Number.MAX_SAFE_INTEGER).nullable(),
    tokensOut: count(Number.MAX_SAFE_INTEGER).nullable(),
    stopReason: z.enum(STOP_REASONS),
  })
  .superRefine((record, ctx) => {
    const problem = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    const machine = {
      toolCalls: record.toolCalls,
      latencyMs: record.latencyMs,
      costMicroUsd: record.costMicroUsd,
      tokensIn: record.tokensIn,
      tokensOut: record.tokensOut,
    };

    if (record.outcome === null) {
      if (record.role !== null || record.findings.length > 0 || record.hypotheses.length > 0) {
        problem("outcome", "a run with no result has no role, findings or hypotheses");
      }
    } else if ((record.outcome === "escalation") !== (record.role !== null)) {
      problem("role", "an escalation names a role, and only an escalation does");
    }

    if ((record.stopReason === "completed") !== (record.outcome !== null)) {
      problem("stopReason", "a run completes with a result, and only then");
    }

    if ((record.model === null) !== (record.configVersion === null)) {
      problem("configVersion", "a model and its configuration version come together");
    }

    if (record.arm === "manual") {
      if (record.minutes === null) problem("minutes", "the manual arm records its minutes");
      if (record.model !== null) problem("model", "the manual arm has no model");
      for (const [name, value] of Object.entries(machine)) {
        if (value !== null) problem(name, "the manual arm has no machine measures");
      }
    } else {
      if (record.minutes !== null) problem("minutes", "only the manual arm records minutes");
      // An agent run that stopped may have lost its answer before it was timed (below).
      if (record.latencyMs === null && !(record.arm === "agent" && record.stopReason !== "completed")) {
        problem("latencyMs", "a machine arm records its latency");
      }
    }

    if (record.arm === "deterministic") {
      if (record.model !== null) problem("model", "the deterministic arm has no model");
      // It costs nothing and calls no tool, so a cost, a token count or a tool-call count here is a runner attributing the agent's to it.
      for (const name of ["toolCalls", "costMicroUsd", "tokensIn", "tokensOut"] as const) {
        if (machine[name] !== null) problem(name, "the deterministic arm has no tool calls, cost or tokens");
      }
      if (record.unsupportedClaims !== 0) problem("unsupportedClaims", "a /1 result has no free text to make a claim in");
    }

    if (record.arm === "agent") {
      if (record.model === null) problem("model", "the agent arm records its model and configuration");
      // A completed run's figures are always in its run record. A run that
      // stopped can end without its record being finished (a refused finish
      // leaves the reservation to expire with no figures), and the runner can
      // lose the assist's answer before timing it: its figures are then
      // unknown, not zero.
      if (record.stopReason === "completed") {
        for (const [name, value] of Object.entries(machine)) {
          if (value === null) problem(name, "the agent arm records every machine measure of a completed run");
        }
      }
    }
  });

export type RunRecord = z.infer<typeof runRecordSchema>;

/** The reason a record fails the schema, never a value it holds: a path and zod's issue code. */
export function runRecordProblem(record: unknown): string | null {
  const parsed = runRecordSchema.safeParse(record);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  const where = issue.path.map((part) => (typeof part === "number" ? "[]" : String(part))).join("/") || "/";
  return `${where} (${issue.code})`;
}

/** What the rubric reads of a record: its answer, in the shape `score` takes. */
export function answerOfRecord(record: RunRecord): ScorableAnswer {
  return {
    outcome: record.outcome,
    escalateTo: record.role,
    findings: record.findings.map((cat) => ({ cat })),
    hypotheses: record.hypotheses.map((code) => ({ code })),
  };
}
