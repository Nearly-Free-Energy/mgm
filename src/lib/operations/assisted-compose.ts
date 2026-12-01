/**
 * The assisted step as one request of the person's own session (#133 A3-7,
 * ADR-009 decision 6): compose the operations capability the way every other
 * step does (access, the operations plugin's gate, one request scope), ask
 * the assistant plugin's gate for its own refusal codes, then run the step
 * with the gate asked again before every model call (`assist-gate.ts`).
 *
 * Nothing calls this yet: A3-8 adds the route and the action. The harness is
 * an argument, with the registered double (`assisted-wiring.ts`) as the
 * default and the only one MGM registers, so nothing here can call a model.
 * Plain start and continue never come through here and never ask the
 * assistant's gate, so they work with the plugin off.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { assistantGateDecision, assistantStepGate } from "./assist-gate";
import { runAssistedStep, type AssistedStepResult } from "./assisted-step";
import { REGISTERED_BUDGETS, registeredHarness, type HarnessFactory } from "./assisted-wiring";
import { composeOperations } from "./compose";
import { operationsFailure } from "./repository";
import type { Budgets } from "@/lib/assistant/harness/budgets";

export type AssistedStepOptions = {
  supabase: SupabaseClient;
  organizationId: string;
  operationId: string;
  signal?: AbortSignal;
  /** The harness for this step; the registered double when omitted. */
  harness?: HarnessFactory;
  budgets?: Budgets;
  now?: () => number;
};

export async function composeAssistedStep(options: AssistedStepOptions): Promise<AssistedStepResult> {
  const composed = await composeOperations({ supabase: options.supabase, organizationId: options.organizationId });
  if (!composed.ok) return { ok: false, failure: composed, investigationId: null };
  try {
    // Before anything is read or captured, with the gate's own code and copy.
    const decision = await assistantGateDecision(options.supabase, options.organizationId);
    if (!decision.ok) {
      return {
        ok: false,
        failure: operationsFailure({ status: decision.status, code: decision.code, message: decision.message }),
        investigationId: null,
      };
    }
    const operations = composed.data.operations;
    return await runAssistedStep(
      {
        operations,
        harness: (options.harness ?? registeredHarness)({ operations }),
        budgets: options.budgets ?? REGISTERED_BUDGETS,
        gate: assistantStepGate(options.supabase, options.organizationId),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.now ? { now: options.now } : {}),
      },
      options.operationId
    );
  } finally {
    await composed.data.dispose();
  }
}
