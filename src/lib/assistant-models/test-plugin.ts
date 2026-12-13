/**
 * The model provider test double (#133 A3-11): a provider that calls no one
 * and needs no credential, for tests of the registry and of what is built on
 * it. It is not in `PLATFORM_PLUGINS`, so no installation registers it;
 * `__tests__/anthropic-plugin.test.ts` holds that, and an import of this file
 * from outside a test fails `model-provider-boundary.test.ts`.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import { echoModel } from "@/lib/assistant/harness/scripted";
import "@/lib/runtime/services";

export const TEST_PROVIDER_NAME = "test-double";

export const TestModelProviderPlugin = {
  name: "test-model-provider",
  inject: ["modelProviders"],
  apply(ctx: Context) {
    ctx.effect(() =>
      ctx.modelProviders.register({
        name: TEST_PROVIDER_NAME,
        host: null,
        model: "double",
        identity: { harnessId: "test-double", harnessVersion: "1", modelConfigId: "test-double:c1" },
        // Reads nothing and proposes nothing: a run on it stops as an invalid proposal.
        create: () => echoModel({ calls: [], from: "none" }),
      })
    );
  },
} satisfies Plugin.Object<void>;
