/**
 * The run loop (#133 A3-1). It owns everything that must hold whichever model
 * answers:
 *
 * - Budgets and the abort signal are checked here, before every model call and
 *   tool call, and a step's usage is counted here. An adapter reports usage and
 *   is trusted with none of the limits.
 * - The gate check is asked before every model call; a deny, or a check that
 *   throws, stops the run before the call.
 * - A tool call is looked up in the registry by its id and takes no argument.
 *   The read target is built here from the tool's definition and the run's
 *   scope, so the port never sees a path, view id or href a model wrote.
 * - A calculation gets the rows this run's reads returned and nothing else.
 * - The proposal is checked against `siteDayResultSchema` before it leaves.
 * - Every stop has a closed reason and a trace event with no free text.
 *
 * A stopped run returns no proposal. Whoever starts a run decides what a stop
 * means for the operation; this module never touches one.
 *
 * Pure apart from the injected ports and clock.
 */
import { siteDayResultSchema } from "@/lib/operations/site-day-result";
import { assertBudgets, emptyUsage, exhaustedBudget, type BudgetKind, type Usage } from "./budgets";
import type {
  CalculationAnswer,
  Harness,
  HarnessOutcome,
  HarnessTask,
  ModelPort,
  ModelStep,
  Observation,
  ReadAnswer,
  ReadPort,
  ReadRow,
  ReadTarget,
  RunOptions,
  StopReason,
} from "./ports";
import { RUN_SCOPE_FIELDS } from "./ports";
import type { ToolRegistry } from "./registry";
import { EVIDENCE_POINTER_RE, TRACE_MAX_POINTERS, type TraceEvent } from "./trace";

export type HarnessDeps = { registry: ToolRegistry; reads: ReadPort; model: ModelPort };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const BUDGET_STOP: Record<BudgetKind, StopReason> = {
  model_calls: "budget_model_calls",
  tool_calls: "budget_tool_calls",
  wall_clock: "budget_wall_clock",
  tokens: "budget_tokens",
  cost: "budget_cost",
};

/** True when a call carries an argument: anything but undefined, null or an empty plain object. */
function hasArguments(args: unknown): boolean {
  if (args === undefined || args === null) return false;
  return !(typeof args === "object" && !Array.isArray(args) && Object.keys(args).length === 0);
}

const validPointers = (ids: readonly string[]) =>
  Array.isArray(ids) && ids.length <= TRACE_MAX_POINTERS && ids.every((id) => typeof id === "string" && EVIDENCE_POINTER_RE.test(id));

const validUsage = (value: unknown): value is { tokens: number; cost: number } => {
  const usage = value as { tokens?: unknown; cost?: unknown } | null;
  return (
    typeof usage?.tokens === "number" &&
    typeof usage?.cost === "number" &&
    Number.isFinite(usage.tokens) &&
    Number.isFinite(usage.cost) &&
    usage.tokens >= 0 &&
    usage.cost >= 0
  );
};

export function createHarness(deps: HarnessDeps): Harness {
  return { run: (task, options) => runHarness(deps, task, options) };
}

export async function runHarness(deps: HarnessDeps, task: HarnessTask, options: RunOptions): Promise<HarnessOutcome> {
  assertBudgets(options.budgets);
  for (const field of RUN_SCOPE_FIELDS) {
    if (typeof task.scope?.[field] !== "string" || !UUID_RE.test(task.scope[field])) {
      throw new TypeError(`the run's scope needs a ${field} that is an id`);
    }
  }
  const { budgets, signal, gate } = options;
  const now = options.now ?? Date.now;
  const started = now();
  const elapsed = () => now() - started;
  const trace: TraceEvent[] = [];
  const usage: Usage = emptyUsage();
  const observations: Observation[] = [];
  const rows: ReadRow[] = [];
  const tools = deps.registry.describe();

  const stop = (reason: StopReason, event: TraceEvent): HarnessOutcome => {
    trace.push(event);
    return { status: "stopped", reason, trace, usage: { ...usage } };
  };
  const budgetStop = (step: number, budget: BudgetKind) => stop(BUDGET_STOP[budget], { kind: "budget_stop", step, budget });

  /** The signal a port gets: the caller's, and the wall clock still left. */
  const callSignal = () => AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, budgets.wallClockMs - elapsed()))]);

  /** What a thrown error from a port means: the caller aborted, the time ran out, or the adapter broke. */
  const failure = (step: number): HarnessOutcome => {
    if (signal.aborted) return stop("aborted", { kind: "aborted", step });
    if (elapsed() >= budgets.wallClockMs) return budgetStop(step, "wall_clock");
    return stop("adapter_failed", { kind: "adapter_failed", step });
  };

  for (let step = 1; ; step++) {
    if (signal.aborted) return stop("aborted", { kind: "aborted", step });
    const before = exhaustedBudget(budgets, usage, elapsed(), "model_call");
    if (before) return budgetStop(step, before);

    let decision: "allow" | "deny";
    try {
      decision = await gate(step, callSignal());
    } catch {
      decision = "deny";
    }
    if (decision !== "allow") return stop("gate_denied", { kind: "gate_denied", step });
    if (signal.aborted) return stop("aborted", { kind: "aborted", step });
    const afterGate = exhaustedBudget(budgets, usage, elapsed(), "model_call");
    if (afterGate) return budgetStop(step, afterGate);

    trace.push({ kind: "step_start", step });
    usage.modelCalls += 1;
    let response: ModelStep;
    try {
      response = await deps.model.next({ step, tools, observations: [...observations] }, callSignal());
    } catch {
      return failure(step);
    }
    // The step's output is discarded when the caller aborted while it ran.
    if (signal.aborted) return stop("aborted", { kind: "aborted", step });
    if (!validUsage(response?.usage)) return stop("adapter_failed", { kind: "adapter_failed", step });
    usage.tokens += response.usage.tokens;
    usage.cost += response.usage.cost;
    const overspent = exhaustedBudget(budgets, usage, elapsed(), "after_call");
    if (overspent) return budgetStop(step, overspent);

    if (response.kind === "proposal") {
      const parsed = siteDayResultSchema.safeParse(response.result);
      if (!parsed.success) return stop("proposal_invalid", { kind: "proposal_invalid", step });
      trace.push({ kind: "proposed_result", step });
      return { status: "proposed", proposal: parsed.data, trace, usage: { ...usage } };
    }
    if (response.kind !== "tool_calls" || !Array.isArray(response.calls)) {
      return stop("adapter_failed", { kind: "adapter_failed", step });
    }

    for (const call of response.calls) {
      if (signal.aborted) return stop("aborted", { kind: "aborted", step });
      const spent = exhaustedBudget(budgets, usage, elapsed(), "tool_call");
      if (spent) return budgetStop(step, spent);

      const tool = typeof call?.tool === "string" ? deps.registry.get(call.tool) : undefined;
      if (!tool) return stop("tool_refused", { kind: "tool_refused", step, reason: "unknown_tool" });
      if (hasArguments(call.args)) return stop("tool_refused", { kind: "tool_refused", step, reason: "arguments_not_accepted" });
      usage.toolCalls += 1;

      let answer: ReadAnswer | CalculationAnswer;
      if (tool.kind === "view-read") {
        const target: ReadTarget = {
          view: tool.view,
          params: Object.fromEntries(Object.entries(tool.params).map(([name, field]) => [name, task.scope[field]])),
        };
        let read;
        try {
          read = await deps.reads.read(target, callSignal());
        } catch {
          return failure(step);
        }
        if (!read.ok) return stop("read_refused", { kind: "read_refused", step, tool: tool.id, code: read.code });
        rows.push(...read.rows);
        answer = read;
      } else {
        try {
          answer = await tool.run([...rows]);
        } catch {
          return failure(step);
        }
      }
      if (signal.aborted) return stop("aborted", { kind: "aborted", step });
      if (!validPointers(answer.evidenceIds)) return stop("adapter_failed", { kind: "adapter_failed", step });
      trace.push({ kind: "tool_call", step, tool: tool.id, evidence: [...answer.evidenceIds] });
      observations.push({ tool: tool.id, answer });
    }
  }
}
