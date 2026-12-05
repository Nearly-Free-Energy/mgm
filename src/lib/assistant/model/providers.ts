/**
 * The registry of model providers (#133 A3-11, ADR-007 decision 5, ADR-009
 * decision 5).
 *
 * A root service of MGM's runtime, like the metering and payment registries:
 * a platform plugin registers a provider into it, and a provider is present
 * only because its plugin registered it (`src/lib/assistant-models/`). The
 * installation's provider registers only while its model credential is set,
 * so with none set the registry is empty and MGM works as it did. This module
 * names no vendor and holds no credential: `assisted-step.test.ts` keeps the
 * assistant code free of any way to reach a model. It is not a request service
 * (`REQUEST_SERVICES` in `src/lib/runtime/scope.ts`): it holds no request
 * data, and a request scope sees the root's instance.
 *
 * A provider turns a model name into the harness's `ModelPort`
 * (`../harness/ports.ts`); the registry itself makes no call. It carries the
 * host each provider's calls go to, which is what Settings, the start-up log
 * and the Ask the assistant step name to people and which a test can compare
 * with ADR-009 decision 5, and the model the installation configured for it
 * with the three tokens a run record names it by (A3-12): the harness, its
 * version (the code's and the procedure's) and the model configuration. The
 * installation runs one provider (`chosen()`); a second registered at once is
 * refused rather than picked between, since which one a run used would then
 * be unsaid.
 *
 * Errors carry a closed code and a name the registry's authors wrote, never a
 * value a caller or a credential supplied, so none can reach a log.
 *
 * Pure: no environment, no network, no server-only import.
 */
import type { ModelPort } from "../harness/ports";

export const PROVIDER_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** A model's name as a vendor writes it. Anything else is refused before a provider sees it. */
export const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export type ModelProviderOptions = { readonly model: string };

/**
 * What a run record names a run by (the table's three token columns, A3-9;
 * `AssistantRunIdentity` in `src/lib/operations/types.ts`, whose shape this
 * repeats so that this module imports nothing of operations). Each is a token
 * the database checks again; a provider writes them from its own
 * configuration, never from a model's output or a person's text.
 */
export type ProviderRunIdentity = { readonly harnessId: string; readonly harnessVersion: string; readonly modelConfigId: string };

export type ModelProviderDef = {
  readonly name: string;
  /**
   * The host this provider's calls go to, written in the plugin that
   * registers it and shown to people, or null for a double that calls no one.
   */
  readonly host: string | null;
  /** The model this installation configured for runs on this provider (the installation's model setting, or its default), as the provider's `create` is asked for it. */
  readonly model: string;
  /** What a run on this provider is recorded as, with `model` in it. */
  readonly identity: ProviderRunIdentity;
  create(options: ModelProviderOptions): ModelPort;
};

/** What the installation's runs use: the one registered provider, as `chosen()` reports it. */
export type ChosenProvider = {
  readonly name: string;
  readonly host: string | null;
  readonly model: string;
  readonly identity: ProviderRunIdentity;
};

export const MODEL_PROVIDER_ERRORS = [
  "bad_provider_name",
  "duplicate_provider",
  "unknown_provider",
  "bad_model_name",
  "bad_provider_identity",
  "ambiguous_provider",
] as const;
export type ModelProviderErrorCode = (typeof MODEL_PROVIDER_ERRORS)[number];

const MESSAGES: Record<ModelProviderErrorCode, string> = {
  bad_provider_name: "A model provider's name is a short lowercase word.",
  duplicate_provider: "A model provider with this name is already registered.",
  unknown_provider: "No model provider with this name is registered.",
  bad_model_name: "The model's name is not one a provider accepts.",
  bad_provider_identity: "A model provider's model and run identity are tokens a run record accepts.",
  ambiguous_provider: "More than one model provider is registered, so no one of them is the installation's.",
};

export class ModelProviderError extends Error {
  constructor(readonly code: ModelProviderErrorCode) {
    super(MESSAGES[code]);
    this.name = "ModelProviderError";
  }
}

/** The shapes of the run record's three tokens (migration 20261130120000, the `operation_agent_runs` checks). */
const IDENTITY_TOKEN_RE = /^[a-z0-9][a-z0-9._:/-]{0,63}$/;
const IDENTITY_VERSION_RE = /^(?=.*[0-9])[a-z0-9]+([._-][a-z0-9]+){0,4}$/;

function validIdentity(identity: ProviderRunIdentity | undefined): boolean {
  return (
    typeof identity?.harnessId === "string" &&
    IDENTITY_TOKEN_RE.test(identity.harnessId) &&
    typeof identity.harnessVersion === "string" &&
    identity.harnessVersion.length <= 64 &&
    IDENTITY_VERSION_RE.test(identity.harnessVersion) &&
    typeof identity.modelConfigId === "string" &&
    IDENTITY_TOKEN_RE.test(identity.modelConfigId)
  );
}

export class ModelProviderRegistry {
  private readonly providers = new Map<string, ModelProviderDef>();

  /** Registers a provider and returns what undoes it, as the other registries do. */
  register(def: ModelProviderDef): () => void {
    const { name, host, model, identity, create } = def;
    if (typeof name !== "string" || !PROVIDER_NAME_RE.test(name)) throw new ModelProviderError("bad_provider_name");
    if (this.providers.has(name)) throw new ModelProviderError("duplicate_provider");
    if (typeof model !== "string" || !MODEL_NAME_RE.test(model) || !validIdentity(identity)) throw new ModelProviderError("bad_provider_identity");
    const entry: ModelProviderDef = Object.freeze({ name, host, model, identity: Object.freeze({ ...identity }), create });
    this.providers.set(name, entry);
    return () => {
      if (this.providers.get(name) === entry) this.providers.delete(name);
    };
  }

  has(name: string): boolean {
    return this.providers.has(name);
  }

  names(): string[] {
    return [...this.providers.keys()];
  }

  /** Each provider's name and the host its calls go to: nothing else about it. */
  describe(): { name: string; host: string | null }[] {
    return [...this.providers.values()].map(({ name, host }) => ({ name, host }));
  }

  /**
   * The installation's provider: the one registered, or null when none is,
   * which is MGM as it was. More than one throws `ambiguous_provider`.
   */
  chosen(): ChosenProvider | null {
    const entries = [...this.providers.values()];
    if (entries.length === 0) return null;
    if (entries.length > 1) throw new ModelProviderError("ambiguous_provider");
    const { name, host, model, identity } = entries[0];
    return { name, host, model, identity };
  }

  create(name: string, options: ModelProviderOptions): ModelPort {
    const entry = this.providers.get(name);
    if (!entry) throw new ModelProviderError("unknown_provider");
    if (typeof options?.model !== "string" || !MODEL_NAME_RE.test(options.model)) throw new ModelProviderError("bad_model_name");
    return entry.create({ model: options.model });
  }
}
