/**
 * The record of one run of one arm on one case (#133 A3): what the three-arm
 * comparison stores, so that a result can be re-scored, compared and
 * reproduced from the record alone.
 *
 * Closed vocabulary only. Every string is a code from a closed list or a
 * token of a fixed shape (a commit hash, a model id, a version label), and
 * every other field is a bounded integer: no prompt, no model text, no
 * operator note, no credential and no free text of any kind can be stored in
 * it, and a key it does not name is refused. A narrative, if A3 gets one, is a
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
] as const;
export type StopReason = (typeof STOP_REASONS)[number];

/** A model id or a configuration version: lower-case letters, digits and `._-`, at most 64, no spaces. */
const TOKEN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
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
     * seed ever stops fitting this token shape, this is a new schema name. A
     * model's own sampling seed, if one is recorded, is a separate field.
     */
    seed: z.string().regex(TOKEN),
    /** Null for an arm with no model. */
    model: z.string().regex(TOKEN).nullable(),
    /** Version of the harness configuration (procedure text, tool list, budgets); null for an arm with none. */
    configVersion: z.string().regex(TOKEN).nullable(),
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
      if (record.latencyMs === null) problem("latencyMs", "a machine arm records its latency");
    }

    if (record.arm === "deterministic") {
      if (record.model !== null) problem("model", "the deterministic arm has no model");
      if (record.unsupportedClaims !== 0) problem("unsupportedClaims", "a /1 result has no free text to make a claim in");
    }

    if (record.arm === "agent") {
      if (record.model === null) problem("model", "the agent arm records its model and configuration");
      for (const [name, value] of Object.entries(machine)) {
        if (value === null) problem(name, "the agent arm records every machine measure");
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
