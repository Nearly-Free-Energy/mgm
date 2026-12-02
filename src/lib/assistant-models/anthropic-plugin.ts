/**
 * The platform plugin that registers the Claude API as MGM's model provider
 * (#133 A3-11, ADR-007 decision 5, ADR-009 decision 5), only while the
 * installation's credential, `MGM_ANTHROPIC_API_KEY`, is set and usable.
 * With none set it registers nothing and MGM works as it did, as the fixture
 * metering provider (`src/lib/metering/fixture/plugin.ts`) registers only
 * while `MGM_METERING_FIXTURES` is on.
 *
 * The setting is read once, when the root loads its platform plugins; the
 * credential is held in a `ModelCredential` that only the adapter can read.
 * Registration makes no network call and the adapter makes none yet: the
 * Messages API loop is A3-12's, and until then a port from this provider
 * refuses every step with `not_implemented`, which the harness stops on as
 * `adapter_failed`. If an adapter that calls the vendor is added here, the
 * Settings copy (`ASSISTANT_PLUGIN` in `src/lib/plugins/bundled.ts`) and
 * ADR-009 decision 5 must already say what it sends, and the canary test
 * beside this file must drive it.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import { ModelProviderError, type ModelProviderOptions } from "@/lib/assistant/model/providers";
import type { ModelCredential } from "@/lib/assistant/model/credential";
import type { ModelPort } from "@/lib/assistant/harness/ports";
import { ANTHROPIC_HOST, readModelCredential } from "@/lib/config/model-provider";
import "@/lib/runtime/services";

export const ANTHROPIC_PROVIDER_NAME = "anthropic";

/**
 * The adapter's place. It takes the credential and the model so that A3-12
 * fills in the body without changing who holds what; today it makes no call.
 */
export function createAnthropicModelPort(held: { credential: ModelCredential; options: ModelProviderOptions }): ModelPort {
  return {
    async next() {
      // Nothing here reads `held.credential`: no call is made until A3-12.
      void held;
      throw new ModelProviderError("not_implemented");
    },
  };
}

export const AnthropicModelPlugin = {
  name: "anthropic-model",
  inject: ["modelProviders"],
  apply(ctx: Context) {
    // Read once, when the root loads its platform plugins.
    const read = readModelCredential();
    if (read.state !== "set") return;
    const { credential } = read;
    // Registration is undone when this fiber unloads.
    ctx.effect(() =>
      ctx.modelProviders.register({
        name: ANTHROPIC_PROVIDER_NAME,
        host: ANTHROPIC_HOST,
        create: (options) => createAnthropicModelPort({ credential, options }),
      })
    );
  },
} satisfies Plugin.Object<void>;
