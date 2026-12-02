/**
 * The harnesses the installation can run for the assisted step (#133 A3-7,
 * A3-12, ADR-009 decision 4): the scripted double, and the one that calls the
 * installation's model provider.
 *
 * The scripted double is what runs while no model provider is registered,
 * which is MGM as it was before a key was set: the double over the production
 * tool list (one read of the investigation view, A3-5, and the
 * `investigate_stored` calculation), with the real read list naming the views
 * it may read, proposing what the deterministic investigator computes. It
 * calls no one. The provider's harness (`providerHarness`) is the same
 * registry, runner, reader and limits with a real model in the double's
 * place, and it exists only for a provider that the model provider registry
 * holds (`./assisted-model.ts`), which holds one only while the
 * installation's credential and model are set. Both read through the factory's
 * context (`HarnessContext.reads`): the route gives it the host's reader over
 * the person's own session (`hostReadPort`, A3-6b, A3-8), so each reads the
 * investigation the way the other does, through the assistant read interface.
 *
 * `REGISTERED_HARNESS_KINDS` is what the registration test pins: a third entry
 * is a new implementation reaching production, with its own review.
 *
 * Pure: no clock, no network. It reads the assistant read list, a constant.
 */
import { assertBudgets, type Budgets } from "@/lib/assistant/harness/budgets";
import { ASSISTANT_READS } from "@/lib/gui/assistant-reads";
import type { Harness, ModelPort, ReadPort } from "@/lib/assistant/harness/ports";
import { PRODUCTION_TOOLS } from "@/lib/assistant/harness/production";
import { ToolRegistry, readableViewIds } from "@/lib/assistant/harness/registry";
import { createHarness } from "@/lib/assistant/harness/runner";
import { echoModel } from "@/lib/assistant/harness/scripted";
import type { OperationsCapabilityContract } from "./repository";

export const REGISTERED_HARNESS_KINDS = ["scripted", "provider"] as const;

/** The tool ids the registered double calls, in order, and the one whose answer it proposes. */
export const REGISTERED_DOUBLE_CALLS = ["read_investigation", "investigate_stored"] as const;

/**
 * What a harness factory is given: the person's own capability for the
 * request, and the reader the run's views are read through, made for this
 * request's session and organization (the route builds it from the host's
 * `hostReadPort`, which asks the assistant plugin's gate before every read).
 * The factory runs once per step.
 */
export type HarnessContext = { operations: OperationsCapabilityContract; reads: ReadPort };
export type HarnessFactory = (context: HarnessContext) => Harness;

/**
 * What the run record keeps about the registered harness (the table's token
 * columns; evaluation/run-record.ts's MODEL_ID and CONFIG_VERSION). The model
 * configuration is the double's own: no model is named.
 */
export const REGISTERED_RUN_IDENTITY = Object.freeze({
  harnessId: "scripted",
  harnessVersion: "1",
  modelConfigId: "scripted-echo",
});

export const registeredHarness: HarnessFactory = ({ reads }) =>
  createHarness({
    registry: ToolRegistry.define(PRODUCTION_TOOLS, readableViewIds(ASSISTANT_READS)),
    reads,
    model: echoModel({ calls: REGISTERED_DOUBLE_CALLS, from: "investigate_stored" }),
  });

/**
 * The harness for a model the provider registry made a port of: the
 * production tools over the reader the route gives it, and that model. The
 * port is made once per step of the person's, for one run, so it holds one
 * run's conversation and no more (`createMessagesPort`).
 */
export const providerHarness =
  (model: ModelPort): HarnessFactory =>
  ({ reads }) =>
    createHarness({ registry: ToolRegistry.define(PRODUCTION_TOOLS, readableViewIds(ASSISTANT_READS)), reads, model });

/**
 * The caps the registered double runs under: ADR-009 decision 6's starting
 * counts and wall clock. The double reports no tokens or cost, so those two
 * caps never bind; they are placeholders, not limits, and the figures that
 * involve money are set with the first real runs (A3-9, A3-12).
 */
export const REGISTERED_BUDGETS: Budgets = Object.freeze({
  modelCalls: 12,
  toolCalls: 8,
  wallClockMs: 120_000,
  tokens: Number.MAX_SAFE_INTEGER,
  cost: Number.MAX_SAFE_INTEGER,
});
assertBudgets(REGISTERED_BUDGETS);

/**
 * The caps a run on the provider runs under (ADR-009 decision 6): the same
 * counts and wall clock, which the first real runs do not change, and the
 * two figures that involve money, a token ceiling and a cost cap per run,
 * which are STARTING VALUES and tushabe's to set from the first runs
 * (A3-14's evaluation reports what a run actually spent):
 *
 * - 500,000 tokens a run, input and output together, summed over its calls.
 *   A run is about three calls, each carrying the investigation's readings
 *   again (the view serves at most 200,000 characters, about 70,000 tokens),
 *   so a run that stays within its tool budget is expected to use a fraction of this;
 *   the ceiling is what stops a loop that does not.
 * - A cost of 1.00 in the provider's own unit, US dollars (`cost` in
 *   `Budgets`, priced from the adapter's table), a run. At the default
 *   model's input price that is the same 500,000 tokens, so neither cap is
 *   looser than the other by much, and the provider-side spend limit
 *   (docs/setup.md, "The assistant's model") stays the one budget that does
 *   not rest on MGM's counting.
 *
 * Both are checked after a call has reported its usage, so a run can pass
 * one by at most the one call that crossed it (`exhaustedBudget`).
 */
export const PROVIDER_BUDGETS: Budgets = Object.freeze({
  modelCalls: 12,
  toolCalls: 8,
  wallClockMs: 120_000,
  tokens: 500_000,
  cost: 1,
});
assertBudgets(PROVIDER_BUDGETS);
