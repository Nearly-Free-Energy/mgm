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
 * - Every stop has a closed reason and a trace event with no free text. Each
 *   event is parsed against `traceEventSchema` as it is recorded, and every
 *   answer a port gives is shape-checked before use, so a port that answers
 *   wrongly, or never, ends the run as a stop and not as an exception.
 * - Every call to a port races the call's abort signal (the caller's, and the
 *   wall clock still left), so a port that ignores its signal cannot hold the
 *   run past either.
 *
 * A stopped run returns no proposal. Whoever starts a run decides what a stop
 * means for the operation; this module never touches one.
 *
 * Pure apart from the injected ports and clock.
 */
import { siteDayResultSchema } from "@/lib/operations/site-day-result";
import { CALCULATIONS } from "./calculations";
import { assertBudgets, emptyUsage, exhaustedBudget, type BudgetKind, type Usage } from "./budgets";
import type {
  CalculationAnswer,
  Harness,
  HarnessOutcome,
  HarnessTask,
  JsonValue,
  ModelPort,
  ModelStep,
  Observation,
  ReadAnswer,
  ReadPort,
  ReadRefusalCode,
  ReadRow,
  ReadTarget,
  RunOptions,
  StepUsage,
  StopReason,
} from "./ports";
import { READ_REFUSALS, RUN_SCOPE_FIELDS } from "./ports";
import type { ToolRegistry } from "./registry";
import { EVIDENCE_POINTER_RE, TRACE_MAX_POINTERS, traceEventSchema, type TraceEvent } from "./trace";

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

const validPointers = (ids: unknown): ids is readonly string[] =>
  Array.isArray(ids) && ids.length <= TRACE_MAX_POINTERS && ids.every((id) => typeof id === "string" && EVIDENCE_POINTER_RE.test(id));

const validUsage = (value: unknown): value is StepUsage => {
  const usage = value as { tokens?: unknown; cost?: unknown; outputTokens?: unknown } | null;
  if (
    typeof usage?.tokens !== "number" ||
    typeof usage?.cost !== "number" ||
    !Number.isFinite(usage.tokens) ||
    !Number.isFinite(usage.cost) ||
    usage.tokens < 0 ||
    usage.cost < 0
  ) {
    return false;
  }
  // Output tokens are a part of the tokens: a count past the whole is a model reporting wrongly.
  const output = usage.outputTokens;
  return output === undefined || (typeof output === "number" && Number.isFinite(output) && output >= 0 && output <= usage.tokens);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A read answer's shape, apart from its evidence ids (`validPointers`). */
const validReadSuccess = (read: Record<string, unknown>): read is Record<string, unknown> & { rows: Record<string, JsonValue>[] } =>
  read.ok === true && Array.isArray(read.rows) && read.rows.every(isRecord);

const validRefusal = (read: Record<string, unknown>) =>
  read.ok === false && typeof read.code === "string" && (READ_REFUSALS as readonly string[]).includes(read.code);

/**
 * Waits for `work`, or rejects as soon as `signal` aborts, so that a port that
 * ignores its signal cannot hold a run. If `work` loses the race its late
 * answer or error is dropped; if it rejects while the race is still open the
 * rejection is the race's.
 */
function raced<T>(work: () => Promise<T> | T, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    let pending: Promise<T>;
    try {
      pending = Promise.resolve(work());
    } catch (error) {
      signal.removeEventListener("abort", onAbort);
      return reject(error);
    }
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * The longest delay a timer keeps: above a signed 32-bit number of milliseconds (about 24.8 days)
 * the timer behind AbortSignal.timeout overflows and fires after about a millisecond. If the
 * platform changes how it clamps, revisit.
 */
const MAX_TIMER_MS = 2 ** 31 - 1;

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

  /** Every event is parsed as it is recorded: the trace holds no free text whatever a port or model returned. */
  const record = (event: TraceEvent) => {
    trace.push(traceEventSchema.parse(event));
  };

  const stop = (reason: StopReason, event: TraceEvent): HarnessOutcome => {
    record(event);
    return { status: "stopped", reason, trace, usage: { ...usage } };
  };
  const budgetStop = (step: number, budget: BudgetKind) => stop(BUDGET_STOP[budget], { kind: "budget_stop", step, budget });

  /**
   * The signal a port gets: the caller's, and the wall clock still left.
   * AbortSignal.timeout takes whole milliseconds and refuses a larger delay
   * than 2^32 - 1 with a RangeError (Node 24), so the time left, which is
   * fractional when the cap or the injected clock is, is rounded up and
   * clamped, and a cap above the clamp is simply not reached by the timer
   * (the runner's own check against the cap still applies). If the platform's
   * limit on a timeout changes, revisit the clamp.
   */
  const callSignal = () =>
    AbortSignal.any([signal, AbortSignal.timeout(Math.min(MAX_TIMER_MS, Math.max(1, Math.ceil(budgets.wallClockMs - elapsed()))))]);

  /**
   * What a thrown error from a port means: the caller aborted, the time ran
   * out (the call's own signal fired, or the clock says so), or the adapter broke.
   */
  const failure = (step: number, call?: AbortSignal): HarnessOutcome => {
    if (signal.aborted) return stop("aborted", { kind: "aborted", step });
    if (call?.aborted || elapsed() >= budgets.wallClockMs) return budgetStop(step, "wall_clock");
    return stop("adapter_failed", { kind: "adapter_failed", step });
  };

  for (let step = 1; ; step++) {
    if (signal.aborted) return stop("aborted", { kind: "aborted", step });
    const before = exhaustedBudget(budgets, usage, elapsed(), "model_call");
    if (before) return budgetStop(step, before);

    let decision: "allow" | "deny";
    const gateSignal = callSignal();
    try {
      decision = await raced(() => gate(step, gateSignal), gateSignal);
    } catch {
      // A check cut short by the caller's abort or the wall clock denied nothing.
      if (signal.aborted) return stop("aborted", { kind: "aborted", step });
      if (gateSignal.aborted || elapsed() >= budgets.wallClockMs) return budgetStop(step, "wall_clock");
      decision = "deny";
    }
    if (decision !== "allow") return stop("gate_denied", { kind: "gate_denied", step });
    if (signal.aborted) return stop("aborted", { kind: "aborted", step });
    const afterGate = exhaustedBudget(budgets, usage, elapsed(), "model_call");
    if (afterGate) return budgetStop(step, afterGate);

    record({ kind: "step_start", step });
    usage.modelCalls += 1;
    let response: ModelStep;
    const modelSignal = callSignal();
    try {
      const remainingMs = Math.max(0, budgets.wallClockMs - elapsed());
      response = await raced(() => deps.model.next({ step, tools, observations: [...observations], remainingMs }, modelSignal), modelSignal);
    } catch (error) {
      // A call the provider answered and billed but whose reply is not used (refused, truncated) still spends:
      // the adapter's error carries that usage, and it is counted before the run stops.
      const billed = (error as { usage?: unknown } | null)?.usage;
      if (validUsage(billed)) {
        usage.tokens += billed.tokens;
        usage.cost += billed.cost;
        if (billed.outputTokens !== undefined) usage.outputTokens = (usage.outputTokens ?? 0) + billed.outputTokens;
      }
      return failure(step, modelSignal);
    }
    // The step's output is discarded when the caller aborted while it ran.
    if (signal.aborted) return stop("aborted", { kind: "aborted", step });
    if (!validUsage(response?.usage)) return stop("adapter_failed", { kind: "adapter_failed", step });
    usage.tokens += response.usage.tokens;
    usage.cost += response.usage.cost;
    if (response.usage.outputTokens !== undefined) usage.outputTokens = (usage.outputTokens ?? 0) + response.usage.outputTokens;
    const overspent = exhaustedBudget(budgets, usage, elapsed(), "after_call");
    if (overspent) return budgetStop(step, overspent);

    if (response.kind === "proposal") {
      const parsed = siteDayResultSchema.safeParse(response.result);
      if (!parsed.success) return stop("proposal_invalid", { kind: "proposal_invalid", step });
      record({ kind: "proposed_result", step });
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
      const callSig = callSignal();
      if (tool.kind === "view-read") {
        const target: ReadTarget = {
          view: tool.view,
          params: Object.fromEntries(Object.entries(tool.params).map(([name, field]) => [name, task.scope[field]])),
        };
        let read: unknown;
        try {
          read = await raced(() => deps.reads.read(target, callSig), callSig);
        } catch {
          return failure(step, callSig);
        }
        if (signal.aborted) return stop("aborted", { kind: "aborted", step });
        if (!isRecord(read)) return stop("adapter_failed", { kind: "adapter_failed", step });
        if (read.ok === false) {
          if (!validRefusal(read)) return stop("adapter_failed", { kind: "adapter_failed", step });
          return stop("read_refused", { kind: "read_refused", step, tool: tool.id, code: read.code as ReadRefusalCode });
        }
        if (!validReadSuccess(read) || !validPointers(read.evidenceIds)) {
          return stop("adapter_failed", { kind: "adapter_failed", step });
        }
        for (const row of read.rows) rows.push(row);
        answer = { ok: true, rows: read.rows, evidenceIds: read.evidenceIds };
      } else {
        let calculated: unknown;
        try {
          calculated = await raced(async () => CALCULATIONS[tool.id]([...rows]), callSig);
        } catch {
          return failure(step, callSig);
        }
        if (signal.aborted) return stop("aborted", { kind: "aborted", step });
        if (!isRecord(calculated) || !validPointers(calculated.evidenceIds)) {
          return stop("adapter_failed", { kind: "adapter_failed", step });
        }
        answer = calculated as CalculationAnswer;
      }
      record({ kind: "tool_call", step, tool: tool.id, evidence: [...answer.evidenceIds] });
      observations.push({ tool: tool.id, answer });
    }
  }
}
