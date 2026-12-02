import "server-only";
import { ModelCredential } from "@/lib/assistant/model/credential";
import type { RuntimeEnv } from "./public-runtime-config";
import type { AssistedRunDestination } from "@/lib/operations/surface/assist-notice";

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
 * `ASSISTED_RUN_DESTINATION` (src/lib/operations/surface/assist-notice.ts), the
 * same answer the Ask the assistant step gives: while it is `"none"` no call
 * is made and the notice says so; when A3-12 sets `"provider"` the notice says
 * what an organization that has the assistant on can send, and the call sites
 * and tests change with it. It is a parameter, not an import, because that
 * module imports this one.
 * Never throws and never prints the value.
 */
export function validateModelCredentialAtStartup(
  destination: AssistedRunDestination,
  env: RuntimeEnv = process.env,
): void {
  const { state } = readModelCredential(env);
  if (state === "invalid") {
    console.error(
      `[mgm] ${MODEL_CREDENTIAL_VARIABLE} is not a usable key; MGM's own assistant has no model provider.`,
    );
  } else if (state === "set") {
    console.info(
      destination === "none"
        ? `[mgm] ${MODEL_CREDENTIAL_VARIABLE} is set; the key is for ${ANTHROPIC_HOST}. No call is made yet: MGM's own assistant has no harness that reaches a model, so nothing is sent for any organization.`
        : `[mgm] ${MODEL_CREDENTIAL_VARIABLE} is set: an organization that has the assistant on can send an investigation's data to ${ANTHROPIC_HOST}, when a person confirms a run.`,
    );
  }
}
