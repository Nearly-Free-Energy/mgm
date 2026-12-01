/**
 * The scripted double (#133 A3-1): a model that replays a recorded list of
 * tool calls, one per step, and then proposes a supplied result. It runs
 * through the same runner as any model, so budgets, the abort signal, the gate
 * check, the registry and the proposal check all apply to it. Deterministic:
 * the step number picks what it says, so one script serves any number of runs.
 *
 * `toolCallsOf(trace)` (`trace.ts`) gives the list of a real run to record.
 */
import type { SiteDayResult } from "@/lib/operations/site-day-result";
import type { Usage } from "./budgets";
import type { Harness, ModelPort, ReadPort } from "./ports";
import type { ToolRegistry } from "./registry";
import { createHarness } from "./runner";

export type Script = {
  /** Tool ids, one call per step, in order. */
  readonly calls: readonly string[];
  readonly proposal: SiteDayResult;
  /** What each step reports; zero when omitted. */
  readonly usagePerStep?: Pick<Usage, "tokens" | "cost">;
};

export function scriptedModel(script: Script): ModelPort {
  const usage = script.usagePerStep ?? { tokens: 0, cost: 0 };
  return {
    async next({ step }) {
      const call = script.calls[step - 1];
      return call === undefined
        ? { kind: "proposal", result: script.proposal, usage }
        : { kind: "tool_calls", calls: [{ tool: call }], usage };
    },
  };
}

/**
 * An echo double: calls the given tools in order, one per step, then proposes
 * what the last answer of the tool named by `from` computed (A3-7). With
 * `investigate_stored` as `from`, it proposes the deterministic investigator's
 * result, which is what the assisted step's tests and the installation's
 * registered double stand for. An answer that was not computed (a read's rows)
 * or never came is proposed as nothing, which the runner refuses as an invalid
 * proposal.
 */
export function echoModel(script: {
  readonly calls: readonly string[];
  readonly from: string;
  readonly usagePerStep?: Pick<Usage, "tokens" | "cost">;
}): ModelPort {
  const usage = script.usagePerStep ?? { tokens: 0, cost: 0 };
  return {
    async next({ step, observations }) {
      const call = script.calls[step - 1];
      if (call !== undefined) return { kind: "tool_calls", calls: [{ tool: call }], usage };
      const answered = [...observations].reverse().find((observation) => observation.tool === script.from);
      const result = answered && "output" in answered.answer ? answered.answer.output : null;
      return { kind: "proposal", result, usage };
    },
  };
}

export function scriptedHarness(deps: { registry: ToolRegistry; reads: ReadPort }, script: Script): Harness {
  return createHarness({ ...deps, model: scriptedModel(script) });
}
