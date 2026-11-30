/**
 * What the installation registers for the assisted step (#133 A3-7, ADR-009
 * decision 4): the scripted double and nothing else. No model provider, no
 * credential and no network call exists in MGM yet (A3-11 and A3-12 add
 * them), so the harness this returns cannot reach a model. It is the
 * double over the production tool list, which is empty until the
 * investigation view is listed for assistants (A3-5), so a run of it stops at
 * its first tool call (`tool_refused`) and leaves the operation running. The
 * reads it is given refuse everything.
 *
 * `REGISTERED_HARNESS_KINDS` is what the registration test pins: a second
 * entry is a new implementation reaching production, which belongs to the
 * pull request that adds the provider, with its own review.
 *
 * Pure: no clock, no network, no server-only import.
 */
import { assertBudgets, type Budgets } from "@/lib/assistant/harness/budgets";
import type { Harness, ReadPort } from "@/lib/assistant/harness/ports";
import { PRODUCTION_TOOLS } from "@/lib/assistant/harness/production";
import { ToolRegistry } from "@/lib/assistant/harness/registry";
import { createHarness } from "@/lib/assistant/harness/runner";
import { echoModel } from "@/lib/assistant/harness/scripted";
import type { OperationsCapabilityContract } from "./repository";

export const REGISTERED_HARNESS_KINDS = ["scripted"] as const;

/** The tool ids the registered double calls, in order, and the one whose answer it proposes. */
export const REGISTERED_DOUBLE_CALLS = ["read_investigation", "investigate_stored"] as const;

/**
 * What a harness factory is given: the person's own capability for the
 * request, so a test double can read through it the way A3-6's reader will
 * read through the host. The factory runs once per step.
 */
export type HarnessContext = { operations: OperationsCapabilityContract };
export type HarnessFactory = (context: HarnessContext) => Harness;

/** A port that answers every read with a refusal: nothing is listed for the installation's double to read. */
const refusingReads: ReadPort = { read: async () => ({ ok: false, code: "not_listed" }) };

export const registeredHarness: HarnessFactory = () =>
  createHarness({
    registry: ToolRegistry.define(PRODUCTION_TOOLS, new Set()),
    reads: refusingReads,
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
