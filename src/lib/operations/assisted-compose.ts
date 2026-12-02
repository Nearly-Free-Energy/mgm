/**
 * The assisted step as one request of the person's own session (#133 A3-7,
 * A3-8, ADR-009 decision 6): ask the assistant plugin's gate for its own
 * refusal codes, then run the step with the gate asked again before every
 * model call (`assist-gate.ts`).
 *
 * The route composes the operations capability itself, the way every other
 * write route of the plugin does (access, the operations plugin's gate, one
 * request scope: `composeOperations`), and hands the capability here. So the
 * order of a request is: the session, the person's access and the operations
 * gate (409 `operations_disabled`), then this module's assistant gate (409
 * `assistant_disabled`), then the step, which reserves its one run in the
 * database before the first model call and ends it whatever happens.
 *
 * The harness is an argument, with the registered double
 * (`assisted-wiring.ts`) as the default and the only one MGM registers, so
 * nothing here can call a model. The reader the harness reads through is an
 * argument too: it is the host's reader over this request's session
 * (`hostReadPort`, built by the route), and this module imports no host
 * module. Plain start and continue never come through here and never ask the
 * assistant's gate, so they work with the plugin off.
 *
 * Not releasable as a feature until A3-10: the double is the only harness,
 * and the view does not yet show a run's history, its provenance or the
 * organization's cap.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Budgets } from "@/lib/assistant/harness/budgets";
import type { ReadPort } from "@/lib/assistant/harness/ports";
import { assistantGateDecision, assistantStepGate } from "./assist-gate";
import { runAssistedStep, type AssistedStepResult } from "./assisted-step";
import { REGISTERED_BUDGETS, REGISTERED_RUN_IDENTITY, registeredHarness, type HarnessFactory } from "./assisted-wiring";
import { operationsFailure, type OperationsCapabilityContract } from "./repository";
import type { AssistantRunIdentity } from "./types";

export type AssistedStepOptions = {
  supabase: SupabaseClient;
  organizationId: string;
  /** Composed for this request by `composeOperations` (the route does it, so the route's gate rule sees it). */
  operations: OperationsCapabilityContract;
  operationId: string;
  /** The microgrid in the request's path: the investigation must belong to it. */
  microgridId: string;
  /** The harness's reads, made for this request's session and organization. */
  reads: ReadPort;
  signal?: AbortSignal;
  /** The harness for this step; the registered double when omitted. */
  harness?: HarnessFactory;
  /** What the run record names; the registered double's when omitted. */
  identity?: AssistantRunIdentity;
  budgets?: Budgets;
  now?: () => number;
};

export async function assistedStep(options: AssistedStepOptions): Promise<AssistedStepResult> {
  // Before anything is read or captured, with the gate's own code and copy.
  const decision = await assistantGateDecision(options.supabase, options.organizationId);
  if (!decision.ok) {
    return {
      ok: false,
      failure: operationsFailure({ status: decision.status, code: decision.code, message: decision.message }),
      investigationId: null,
    };
  }
  const { operations } = options;
  return runAssistedStep(
    {
      operations,
      identity: options.identity ?? REGISTERED_RUN_IDENTITY,
      microgridId: options.microgridId,
      harness: (options.harness ?? registeredHarness)({ operations, reads: options.reads }),
      budgets: options.budgets ?? REGISTERED_BUDGETS,
      gate: assistantStepGate(options.supabase, options.organizationId),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.now ? { now: options.now } : {}),
    },
    options.operationId
  );
}
