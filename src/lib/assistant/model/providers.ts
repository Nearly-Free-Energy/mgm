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
 * (`../harness/ports.ts`). It makes no call here: the Messages API loop is
 * A3-12's. The registry carries the host each provider's calls go to, which
 * is what Settings and the start-up log name to people and which a test can
 * compare with ADR-009 decision 5.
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

export type ModelProviderDef = {
  readonly name: string;
  /**
   * The host this provider's calls go to, written in the plugin that
   * registers it and shown to people, or null for a double that calls no one.
   */
  readonly host: string | null;
  create(options: ModelProviderOptions): ModelPort;
};

export const MODEL_PROVIDER_ERRORS = [
  "bad_provider_name",
  "duplicate_provider",
  "unknown_provider",
  "bad_model_name",
  "not_implemented",
] as const;
export type ModelProviderErrorCode = (typeof MODEL_PROVIDER_ERRORS)[number];

const MESSAGES: Record<ModelProviderErrorCode, string> = {
  bad_provider_name: "A model provider's name is a short lowercase word.",
  duplicate_provider: "A model provider with this name is already registered.",
  unknown_provider: "No model provider with this name is registered.",
  bad_model_name: "The model's name is not one a provider accepts.",
  not_implemented: "This model provider makes no calls yet.",
};

export class ModelProviderError extends Error {
  constructor(readonly code: ModelProviderErrorCode) {
    super(MESSAGES[code]);
    this.name = "ModelProviderError";
  }
}

export class ModelProviderRegistry {
  private readonly providers = new Map<string, ModelProviderDef>();

  /** Registers a provider and returns what undoes it, as the other registries do. */
  register(def: ModelProviderDef): () => void {
    const { name, host, create } = def;
    if (typeof name !== "string" || !PROVIDER_NAME_RE.test(name)) throw new ModelProviderError("bad_provider_name");
    if (this.providers.has(name)) throw new ModelProviderError("duplicate_provider");
    const entry: ModelProviderDef = Object.freeze({ name, host, create });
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

  create(name: string, options: ModelProviderOptions): ModelPort {
    const entry = this.providers.get(name);
    if (!entry) throw new ModelProviderError("unknown_provider");
    if (typeof options?.model !== "string" || !MODEL_NAME_RE.test(options.model)) throw new ModelProviderError("bad_model_name");
    return entry.create({ model: options.model });
  }
}
