/**
 * The harness's ports and the values that cross them (#133 A3-1).
 *
 * The harness runs an assistant's steps without knowing which model answers
 * or how MGM's views are read: both arrive through the interfaces here. It
 * imports no database client, composer, service role, `dispatchView` or
 * `readForAssistant` (`src/lib/assistant/__tests__/import-boundary.test.ts`
 * holds that), so every read an investigation makes enters through a
 * `ReadPort` that a later step implements over the assistant read interface
 * (ADR-007 decision 7). If a port gains a way to name a path, a view or a
 * record by a value the model chose, the guarantees written in `runner.ts`
 * and `registry.ts` stop holding; revisit both.
 *
 * Pure: no clock, no network, no server-only import.
 */
import type { SiteDayResult } from "@/lib/operations/site-day-result";
import type { Budgets, Usage } from "./budgets";
import type { ToolId } from "./registry";
import type { TraceEvent } from "./trace";

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** One flat row of what a read returned; the only input a calculation takes. */
export type ReadRow = { readonly [key: string]: JsonValue };

/**
 * What a run is about, chosen by the server from the operation: never from
 * the model. A view-read tool's path parameters are filled from these two
 * fields only (`registry.ts`).
 */
export type RunScope = { readonly microgridId: string; readonly operationId: string };
export const RUN_SCOPE_FIELDS = ["microgridId", "operationId"] as const satisfies readonly (keyof RunScope)[];

/** A view and the path parameters the server chose for it. */
export type ReadTarget = { readonly view: string; readonly params: Readonly<Record<string, string>> };

export type ReadAnswer = {
  readonly ok: true;
  readonly rows: readonly ReadRow[];
  /** Evidence ids, or ids with a pointer into an item (`EVIDENCE_POINTER_RE`), of the rows. */
  readonly evidenceIds: readonly string[];
};

/**
 * Why a read was refused, as closed codes. The host's refusals (the
 * assistant gate says no or cannot answer, the view is not listed, a
 * reference was withheld, the answer was too large, the person reaches no
 * such organization, the host could not read it) map onto these in
 * `readRefusalFor` (`src/lib/gui/host/server/harness-read.ts`), by status
 * and code and never by message; a new host refusal needs a code here, and
 * `trace.ts` takes its closed list from this one.
 */
export const READ_REFUSALS = [
  "assistant_disabled",
  "gate_unavailable",
  "not_listed",
  "refused_reference",
  "output_too_large",
  /** The person is not signed in or reaches no such organization (a tenant, or another organization's manager). */
  "no_access",
  /** The host could not give the answer and has no closer code: unavailable, a view that failed to load, an answer its schema refused. */
  "read_failed",
  /** A plugin the view needs, not the assistant's own, is off for the organization (the operations plugin, for the investigation view). */
  "plugin_disabled",
] as const;
export type ReadRefusalCode = (typeof READ_REFUSALS)[number];
export type ReadRefusal = { readonly ok: false; readonly code: ReadRefusalCode };

export interface ReadPort {
  /** The target is built by the runner from a registered tool and the run's scope, never from a model's value. */
  read(target: ReadTarget, signal: AbortSignal): Promise<ReadAnswer | ReadRefusal>;
}

export type CalculationAnswer = {
  readonly output: JsonValue;
  readonly evidenceIds: readonly string[];
};

/** What the model is shown of a tool's answer. */
export type Observation = { readonly tool: ToolId; readonly answer: ReadAnswer | CalculationAnswer };

/**
 * A tool call the model asked for. `args` exists so that a model that sends
 * some is refused (`arguments_not_accepted`): no tool takes an argument.
 */
export type ToolCallRequest = { readonly tool: string; readonly args?: unknown };

export type ModelInput = {
  readonly step: number;
  readonly tools: readonly { readonly id: ToolId; readonly kind: "view-read" | "calculation" }[];
  readonly observations: readonly Observation[];
  /**
   * The wall clock the run has left when this call starts, in milliseconds.
   * The call's signal already ends at it, so a port never needs this to stay
   * within the run's limit; it is for a port that would otherwise wait (a
   * retry's delay) and should give up rather than wait past the limit. Set
   * by the runner, and absent when a caller builds an input by hand.
   */
  readonly remainingMs?: number;
};

/**
 * What a model step reports. `tokens` is every token the call was billed for
 * and `cost` its price, both counted against the run's caps. `outputTokens`,
 * when a model reports it, is the part of `tokens` that was output, so the
 * run record can keep input and output apart (A3-9's columns).
 */
export type StepUsage = { readonly tokens: number; readonly cost: number; readonly outputTokens?: number };

export type ModelStep =
  | { readonly kind: "tool_calls"; readonly calls: readonly ToolCallRequest[]; readonly usage: StepUsage }
  /** `result` is checked against `siteDayResultSchema` by the runner; a model's value is `unknown` until then. */
  | { readonly kind: "proposal"; readonly result: unknown; readonly usage: StepUsage };

export interface ModelPort {
  next(input: ModelInput, signal: AbortSignal): Promise<ModelStep>;
}

/**
 * Asked before every model call. `deny` stops the run. The caller of the
 * harness supplies the check that asks the assistant gate again, so a plugin
 * switched off mid-run stops the next step (ADR-007 decision 5). A check
 * that throws counts as `deny`.
 */
export type GateCheck = (step: number, signal: AbortSignal) => Promise<"allow" | "deny"> | "allow" | "deny";

export type HarnessTask = { readonly scope: RunScope };

export type RunOptions = {
  readonly budgets: Budgets;
  readonly signal: AbortSignal;
  readonly gate: GateCheck;
  /** Milliseconds since any fixed point; replaced in tests. */
  readonly now?: () => number;
};

export const STOP_REASONS = [
  "budget_model_calls",
  "budget_tool_calls",
  "budget_wall_clock",
  "budget_tokens",
  "budget_cost",
  "aborted",
  "gate_denied",
  "tool_refused",
  "read_refused",
  "adapter_failed",
  "proposal_invalid",
] as const;
export type StopReason = (typeof STOP_REASONS)[number];

export type HarnessOutcome =
  | { readonly status: "proposed"; readonly proposal: SiteDayResult; readonly trace: readonly TraceEvent[]; readonly usage: Usage }
  | { readonly status: "stopped"; readonly reason: StopReason; readonly trace: readonly TraceEvent[]; readonly usage: Usage };

export interface Harness {
  run(task: HarnessTask, options: RunOptions): Promise<HarnessOutcome>;
}
