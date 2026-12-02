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
 * The harness comes from the installation's model provider registry
 * (`assisted-model.ts`): the provider's, while one is registered, which is
 * only while the installation's key and model are set, and the scripted double
 * (`assisted-wiring.ts`) while none is, which calls no one. A caller that
 * passes a harness, an identity and budgets of its own (a test) gets those.
 * The reader the harness reads through is an argument: it is the host's reader over this request's session
 * (`hostReadPort`, built by the route), and this module imports no host
 * module. Plain start and continue never come through here and never ask the
 * assistant's gate, so they work with the plugin off.
 *
 * The investigation page shows the run, where a result came from and the
 * organization's cap (A3-10).
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Budgets } from "@/lib/assistant/harness/budgets";
import type { ReadPort } from "@/lib/assistant/harness/ports";
import { assistantGateDecision, assistantStepGate } from "./assist-gate";
import { runAssistedStep, type AssistedStepResult } from "./assisted-step";
import { currentAssistedRun, type AssistedRun } from "./assisted-model";
import type { HarnessFactory } from "./assisted-wiring";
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
  /**
   * The run this step makes: its harness, the identity the run record names
   * and its limits. The installation's own (`currentAssistedRun`) when
   * omitted; each of the three below overrides its part.
   */
  run?: AssistedRun;
  harness?: HarnessFactory;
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
  // The installation's run is asked for only when something of it is needed: a caller that passes all three has no use for it.
  const { harness, identity, budgets } =
    options.harness !== undefined && options.identity !== undefined && options.budgets !== undefined
      ? { harness: options.harness, identity: options.identity, budgets: options.budgets }
      : await (async () => {
          const run = options.run ?? (await currentAssistedRun());
          return {
            harness: options.harness ?? run.harness,
            identity: options.identity ?? run.identity,
            budgets: options.budgets ?? run.budgets,
          };
        })();
  return runAssistedStep(
    {
      operations,
      identity,
      microgridId: options.microgridId,
      harness: harness({ operations, reads: options.reads }),
      budgets,
      gate: assistantStepGate(options.supabase, options.organizationId),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.now ? { now: options.now } : {}),
    },
    options.operationId
  );
}
