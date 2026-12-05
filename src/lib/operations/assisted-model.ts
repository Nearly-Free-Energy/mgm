/**
 * Which harness an assisted run uses (#133 A3-12, ADR-007 decision 5, ADR-009
 * decisions 4 and 5): the one built from the installation's model provider,
 * or, while none is registered, the scripted double that calls no one.
 *
 * The answer comes from one place, the root's model provider registry
 * (`src/lib/assistant/model/providers.ts`), and the registry holds a provider
 * only because a platform plugin registered it, which the installation's
 * plugin does only while its credential and model are set and usable
 * (`src/lib/assistant-models/`). So no code path here, in the route or in a
 * test builds a harness that reaches a model by any other way, and an
 * installation with no key runs as it did: the double, which proposes what the
 * deterministic investigator computes and sends nothing.
 *
 * `destination` is what the run does with the investigation's data, and is
 * what the Ask the assistant step says (`surface/assist-notice.ts`): it is
 * `"provider"` exactly when a registered provider's calls go to a host. A
 * provider that calls no one (the registry's test double, host null) runs a
 * model and sends nothing, so its step says so.
 *
 * It reads the registry per request, and the registry is fixed when the
 * runtime loads (the key and model are read once), so every request in a
 * process agrees, and a changed key or model needs a restart, as the setup
 * guide says. If a second provider could be chosen per organization or per
 * run, the choice and the step's wording come to be that choice's, and this
 * module changes with them.
 */
import "server-only";

import type { Budgets } from "@/lib/assistant/harness/budgets";
import type { ModelProviderRegistry } from "@/lib/assistant/model/providers";
import { getMgmRuntime } from "@/lib/runtime/root";
import {
  PROVIDER_BUDGETS,
  REGISTERED_BUDGETS,
  REGISTERED_RUN_IDENTITY,
  providerHarness,
  registeredHarness,
  type HarnessFactory,
} from "./assisted-wiring";
import type { AssistedRunDestination } from "./surface/assist-notice";
import type { AssistantRunIdentity } from "./types";

/** The provider a run is made on, as the confirm step names it. */
export type AssistedRunProvider = { readonly name: string; readonly host: string | null; readonly model: string };

export type AssistedRun = {
  /** Null when the run is the scripted double. */
  readonly provider: AssistedRunProvider | null;
  readonly destination: AssistedRunDestination;
  /** Builds the run's harness. A provider's port is made when it is called, once per step of the person's. */
  readonly harness: HarnessFactory;
  readonly identity: AssistantRunIdentity;
  readonly budgets: Budgets;
};

export function assistedRunFrom(providers: ModelProviderRegistry): AssistedRun {
  const chosen = providers.chosen();
  if (chosen === null) {
    return {
      provider: null,
      destination: "none",
      harness: registeredHarness,
      identity: REGISTERED_RUN_IDENTITY,
      budgets: REGISTERED_BUDGETS,
    };
  }
  return {
    provider: { name: chosen.name, host: chosen.host, model: chosen.model },
    destination: chosen.host === null ? "none" : "provider",
    // The port is made when the factory runs, which is once per request, so a run never shares a conversation with another.
    harness: (context) => providerHarness(providers.create(chosen.name, { model: chosen.model }))(context),
    identity: { ...chosen.identity },
    budgets: PROVIDER_BUDGETS,
  };
}

/** The run the installation's registry gives now. */
export async function currentAssistedRun(): Promise<AssistedRun> {
  return assistedRunFrom((await getMgmRuntime()).modelProviders);
}
