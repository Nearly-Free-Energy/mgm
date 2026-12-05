import "server-only";
import { ModelCredential } from "@/lib/assistant/model/credential";
import type { RuntimeEnv } from "./public-runtime-config";
import type { AssistedRunDestination } from "@/lib/operations/assisted-destination";

/**
 * `MGM_ANTHROPIC_API_KEY`: the installation's key for the Claude API, which
 * MGM's own assistant calls with (ADR-007 decision 5, ADR-009 decision 5,
 * #133 A3-11). The name carries MGM's prefix on purpose: a developer's own
 * `ANTHROPIC_API_KEY` is never picked up, so a machine that has one set does
 * not register a provider by accident.
 *
 * Server-only, never `NEXT_PUBLIC_`, and never sent to the browser. Read when
 * the runtime root loads its platform plugins (like `MGM_METERING_FIXTURES`),
 * so a change needs a restart. Unset or blank means no model is configured,
 * and MGM works as it did. A value that cannot be a key counts as unset and
 * never throws: an assistant setting must not stop anything else. The start-up
 * check names the variable and the host, and never the value.
 *
 * The value is checked for its shape only (printable ASCII, no spaces, one
 * header's length), never for a prefix: the vendor's key format is the
 * vendor's to change. If the provider's adapter needs a stricter check, put
 * it there, since a refusal here is silent until the start-up log is read.
 */
export const MODEL_CREDENTIAL_VARIABLE = "MGM_ANTHROPIC_API_KEY";
/** The host the key is sent to, named in the start-up log, the assistant plugin's Settings copy and the Ask the assistant step (ADR-009 decision 5). */
export const ANTHROPIC_HOST = "api.anthropic.com";

const USABLE = /^[\x21-\x7e]{1,512}$/;

/**
 * `MGM_ANTHROPIC_MODEL`: the model MGM's own assistant calls, a server-side
 * setting of its own (#133 A3-12, ADR-009 decision 5). Unset or blank means
 * `DEFAULT_MODEL`. The id is configuration, so it can change without a
 * release, and every run record names it with the configuration version and
 * the procedure's version (`src/lib/assistant-models/anthropic-plugin.ts`).
 *
 * The id is checked for its shape only (lower-case letters, digits, `.`, `_`
 * and `-`, at most 60, which is also the run record's token shape), never
 * against a list: the vendor's catalogue is the vendor's to change. A value
 * of another shape is not repaired and not replaced by the default: the
 * installation then registers no provider at all, and the start-up check
 * says so, naming the variable and never the value, because a mistyped id
 * silently becoming another model would send data to a model nobody chose.
 * Read when the runtime root loads its platform plugins, with the key.
 *
 * Whether the model is a Covered Model (ADR-009 decision 5: a Covered Model
 * requires 30-day retention), and the vendor's retention terms for it, are
 * NOT verified in this repository: re-check them when the default or the
 * setting changes, and at the evaluation's sign-off (A3-14).
 */
export const MODEL_NAME_VARIABLE = "MGM_ANTHROPIC_MODEL";
/** Sonnet 5.5, chosen by tushabe on 1 December 2026 for the first harness and its evaluation. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";

/**
 * The shape a model id may have. It becomes part of the run's model config id
 * (`<model>:<version>`), so it stays inside the registry's identity shape
 * (`IDENTITY_TOKEN_RE` in src/lib/assistant/model/providers.ts) and the run
 * record's CHECK: no `_`, and short enough for the suffix. If either widens or
 * narrows, revisit, or a set value is accepted here and refused at registration.
 */
const USABLE_MODEL = /^[a-z0-9][a-z0-9.-]{0,59}$/;

export type ModelNameState = { state: "default"; model: string } | { state: "set"; model: string } | { state: "invalid" };

export function readModelName(env: RuntimeEnv = process.env): ModelNameState {
  const value = (env.MGM_ANTHROPIC_MODEL ?? "").trim();
  if (value === "") return { state: "default", model: DEFAULT_MODEL };
  if (!USABLE_MODEL.test(value)) return { state: "invalid" };
  return { state: "set", model: value };
}

export type ModelCredentialState =
  | { state: "unset" }
  | { state: "invalid" }
  | { state: "set"; credential: ModelCredential };

export function readModelCredential(env: RuntimeEnv = process.env): ModelCredentialState {
  const value = (env.MGM_ANTHROPIC_API_KEY ?? "").trim();
  if (value === "") return { state: "unset" };
  if (!USABLE.test(value)) return { state: "invalid" };
  return { state: "set", credential: new ModelCredential(value) };
}

/**
 * The start-up check (src/instrumentation.ts): logs an unusable value as an
 * error and a usable one as a notice naming the host the key is for, so a
 * configured model is never silent. What the notice says a key can do comes
 * from `destination`, which instrumentation reads from
 * `ASSISTED_RUN_DESTINATION` (src/lib/operations/assisted-destination.ts): while
 * it is `"none"` no call is made and the notice says so; now that A3-12 has set
 * `"provider"` the notice says what an organization that has the assistant on can
 * send, and the model, when a person confirms a run. The Ask the assistant step
 * itself follows the run that will happen. It is a parameter, not an import,
 * because that module imports this one.
 * Never throws and never prints the value.
 */
export function validateModelCredentialAtStartup(
  destination: AssistedRunDestination,
  env: RuntimeEnv = process.env,
): void {
  const { state } = readModelCredential(env);
  const model = readModelName(env);
  if (state === "invalid") {
    console.error(
      `[mgm] ${MODEL_CREDENTIAL_VARIABLE} is not a usable key; MGM's own assistant has no model provider.`,
    );
  } else if (state === "set" && model.state === "invalid") {
    console.error(
      `[mgm] ${MODEL_NAME_VARIABLE} is not a usable model name; MGM's own assistant has no model provider.`,
    );
  } else if (state === "set" && model.state !== "invalid") {
    console.info(
      destination === "none"
        ? `[mgm] ${MODEL_CREDENTIAL_VARIABLE} is set; the key is for ${ANTHROPIC_HOST}. No call is made yet: MGM's own assistant has no harness that reaches a model, so nothing is sent for any organization.`
        : `[mgm] ${MODEL_CREDENTIAL_VARIABLE} is set: an organization that has the assistant on can send an investigation's data to ${ANTHROPIC_HOST}, when a person confirms a run, with the model ${model.model}.`,
    );
  }
}
