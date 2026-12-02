/**
 * Run limits (#133 A3-1). They are plain parameters of a run, enforced by the
 * runner (`runner.ts`) before every model call and tool call, never by a
 * model adapter, so a different adapter cannot spend what this one may not.
 * No starting value is fixed here: ADR-009 (A3-3) records the numbers the
 * installation runs with.
 *
 * Pure.
 */

export const BUDGET_KINDS = ["model_calls", "tool_calls", "wall_clock", "tokens", "cost"] as const;
export type BudgetKind = (typeof BUDGET_KINDS)[number];

export type Budgets = {
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly wallClockMs: number;
  readonly tokens: number;
  /** In whatever unit the provider's terms price in; compared only with the cost each model step reports. */
  readonly cost: number;
};

/**
 * What a run has used. `outputTokens` is present only once a model step has
 * reported its output tokens, and is part of `tokens`, never added to it.
 */
export type Usage = { modelCalls: number; toolCalls: number; tokens: number; cost: number; outputTokens?: number };

export const emptyUsage = (): Usage => ({ modelCalls: 0, toolCalls: 0, tokens: 0, cost: 0 });

/** Every cap a run needs: a missing one would read as no limit, so `assertBudgets` asks for each by name. */
export const BUDGET_FIELDS = ["modelCalls", "toolCalls", "wallClockMs", "tokens", "cost"] as const satisfies readonly (keyof Budgets)[];

/**
 * Refuses a cap that is missing, not a finite number of at least zero, or, for
 * a count cap, not whole. If `Budgets` gains a field, add it to `BUDGET_FIELDS`:
 * the `satisfies` there checks only that each name exists.
 */
export function assertBudgets(budgets: Budgets): void {
  if (typeof budgets !== "object" || budgets === null) throw new RangeError("budgets must be an object");
  for (const name of BUDGET_FIELDS) {
    const value: unknown = budgets[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new RangeError(`budget ${name} must be a finite number of at least 0`);
    }
  }
  if (!Number.isInteger(budgets.modelCalls) || !Number.isInteger(budgets.toolCalls)) {
    throw new RangeError("budget counts must be whole numbers");
  }
}

/**
 * Which budget stops the run at this point, or null.
 *
 * - `model_call`: before a model call, a cap that is reached stops it.
 * - `tool_call`: before a tool call, the tool-call and wall-clock caps.
 * - `after_call`: after a model step reported its usage, only an overspend
 *   (tokens or cost past the cap, or the wall clock reached) discards the step.
 */
export function exhaustedBudget(
  budgets: Budgets,
  usage: Usage,
  elapsedMs: number,
  next: "model_call" | "tool_call" | "after_call",
): BudgetKind | null {
  if (elapsedMs >= budgets.wallClockMs) return "wall_clock";
  if (usage.tokens > budgets.tokens || (next === "model_call" && usage.tokens >= budgets.tokens)) return "tokens";
  if (usage.cost > budgets.cost || (next === "model_call" && usage.cost >= budgets.cost)) return "cost";
  if (next === "model_call" && usage.modelCalls >= budgets.modelCalls) return "model_calls";
  if (next === "tool_call" && usage.toolCalls >= budgets.toolCalls) return "tool_calls";
  return null;
}
