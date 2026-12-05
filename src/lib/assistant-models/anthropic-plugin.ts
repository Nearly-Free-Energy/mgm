/**
 * The platform plugin that registers the Claude API as MGM's model provider
 * (#133 A3-11 and A3-12, ADR-007 decision 5, ADR-009 decision 5), only while
 * the installation's credential, `MGM_ANTHROPIC_API_KEY`, is set and usable
 * and its model name, `MGM_ANTHROPIC_MODEL` (default `DEFAULT_MODEL`), is
 * usable. With either missing or unusable it registers nothing and MGM works
 * as it did, as the fixture metering provider
 * (`src/lib/metering/fixture/plugin.ts`) registers only while
 * `MGM_METERING_FIXTURES` is on. This is the only way a harness that reaches
 * a model gets into the installation: `src/lib/operations/assisted-model.ts`
 * builds a run's harness from the registry, and with no provider in it the
 * run is the scripted double, which calls no one.
 *
 * The settings are read once, when the root loads its platform plugins; the
 * credential is held in a `ModelCredential` that only the adapter
 * (`anthropic-messages.ts`) can read. Registration makes no network call: a
 * call is made only when a run's port asks for a model step, and that is the
 * adapter's, with the Settings copy (`ASSISTANT_PLUGIN` in
 * `src/lib/plugins/bundled.ts`) and ADR-009 decision 5 already saying what it
 * sends, and the canary test beside this file driving it.
 *
 * What a run record says about the run (`identity`): the harness (`messages-
 * loop`), its version (the code's, `1`, and the procedure's, `PROCEDURE_VERSION`),
 * and the model configuration (the model's id and `MODEL_CONFIG_VERSION`).
 * Written here from configuration, never from a model's output.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import { PROCEDURE_VERSION } from "@/lib/assistant/model/procedure";
import { ANTHROPIC_HOST, readModelCredential, readModelName } from "@/lib/config/model-provider";
import "@/lib/runtime/services";
import { createMessagesPort } from "./anthropic-messages";
import { MODEL_CONFIG_VERSION } from "./messages-api";

export const ANTHROPIC_PROVIDER_NAME = "anthropic";

/** The harness this adapter is, as a run record names it. */
export const HARNESS_ID = "messages-loop";
/** The version of the loop's own code; the procedure's version follows it in the record's `harness_version`. */
export const HARNESS_CODE_VERSION = "1";

export const AnthropicModelPlugin = {
  name: "anthropic-model",
  inject: ["modelProviders"],
  apply(ctx: Context) {
    // Read once, when the root loads its platform plugins.
    const read = readModelCredential();
    if (read.state !== "set") return;
    const name = readModelName();
    if (name.state === "invalid") return;
    const { credential } = read;
    const { model } = name;
    // Registration is undone when this fiber unloads.
    ctx.effect(() =>
      ctx.modelProviders.register({
        name: ANTHROPIC_PROVIDER_NAME,
        host: ANTHROPIC_HOST,
        model,
        identity: {
          harnessId: HARNESS_ID,
          harnessVersion: `${HARNESS_CODE_VERSION}.${PROCEDURE_VERSION}`,
          modelConfigId: `${model}:${MODEL_CONFIG_VERSION}`,
        },
        create: (options) => createMessagesPort({ credential, options }),
      })
    );
  },
} satisfies Plugin.Object<void>;
