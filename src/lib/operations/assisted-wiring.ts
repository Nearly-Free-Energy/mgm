/**
 * What the installation registers for the assisted step (#133 A3-7, ADR-009
 * decision 4): the scripted double and nothing else. No model provider, no
 * credential and no network call exists in MGM yet (A3-11 and A3-12 add
 * them), so the harness this returns cannot reach a model. It is the
 * double over the production tool list (one read of the investigation view,
 * A3-5, and the `investigate_stored` calculation), with the real read list
 * naming the views it may read. Its reads come from the factory's context
 * (`HarnessContext.reads`): the route gives it the host's reader over the
 * person's own session (`hostReadPort`, A3-6b, A3-8), so the double reads the
 * investigation the way a model will, through the assistant read interface.
 * The slice is not releasable as a feature until A3-10 (history, provenance
 * and the run cap in the view); nothing here reaches a model.
 *
 * `REGISTERED_HARNESS_KINDS` is what the registration test pins: a second
 * entry is a new implementation reaching production, which belongs to the
 * pull request that adds the provider, with its own review.
 *
 * Pure: no clock, no network. It reads the assistant read list, a constant.
 */
import { assertBudgets, type Budgets } from "@/lib/assistant/harness/budgets";
import { ASSISTANT_READS } from "@/lib/gui/assistant-reads";
import type { Harness, ReadPort } from "@/lib/assistant/harness/ports";
import { PRODUCTION_TOOLS } from "@/lib/assistant/harness/production";
import { ToolRegistry, readableViewIds } from "@/lib/assistant/harness/registry";
import { createHarness } from "@/lib/assistant/harness/runner";
import { echoModel } from "@/lib/assistant/harness/scripted";
import type { OperationsCapabilityContract } from "./repository";

export const REGISTERED_HARNESS_KINDS = ["scripted"] as const;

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
