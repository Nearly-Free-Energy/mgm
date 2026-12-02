import "server-only";

/**
 * The confirmation step of `operations.assist-investigation` (#133 A3-11;
 * ADR-009 decision 5, chosen by tushabe on 1 December 2026: one switch).
 *
 * The assistant plugin's switch is an organization's consent to MGM's own
 * assistant sending an investigation's data to the model provider, and it is
 * the only setting there is. What keeps that from reaching an organization
 * that turned the plugin on for the person's own assistant alone is that no
 * data leaves for an organization merely because the switch is on or the
 * installation holds a key: a run is a person's confirmed click on this step,
 * which names the provider and what is sent, so every send is a decision of
 * the person who sees it. The step is an `external` action's (the kind that
 * contacts someone outside MGM, `prepare` showing who).
 *
 * `ASSISTED_RUN_DESTINATION` says what a run does with an investigation's data
 * when a model provider is registered: it goes to the provider (A3-12, ADR-009
 * decision 5). The step a person is shown follows the run that will happen,
 * not that constant: `assistedRunFrom` (../assisted-model.ts) answers
 * `"provider"` only while the installation's registry holds a provider whose
 * calls go to a host, which is only while its key and model are set, and
 * `"none"` while the harness is the scripted double (`REGISTERED_HARNESS_KINDS`,
 * ../assisted-wiring.ts), which makes no call, so an installation with no key
 * is told nothing leaves, and is right. `assisted-step.test.ts` fails when a
 * harness that reaches a model can be registered while this constant says
 * `"none"`. If a second provider can be chosen for a run, the step names the
 * one this run will use, and the list below (what leaves) is checked against
 * ADR-009 decision 5 again.
 *
 * What makes the click the consent (#411, resolved in A3-12 with the
 * destination): the action is a `ceremony` and its route requires the step's
 * `digest` (`assistStepDigest`). The host sends the digest of the step it was
 * shown with the confirmation, in the browser and, from a terminal, only
 * after the person has read the step and confirmed it (`mgm do` needs an
 * interactive terminal for a ceremony, and `--yes` stands in for nothing);
 * a request that carries none, or one for another step, starts no run (428
 * `operations_assist_confirmation_required`, 409 `operations_assist_step_changed`,
 * the second prepared again by the host). The digest covers the destination,
 * the provider and its model, every line of what is sent and kept, the
 * organization and the investigation, so a step shown before the model or the
 * words changed cannot start the run that now differs. It is not a secret and
 * not a signature: a script can ask `prepare` for it, as it can ask for the
 * close ceremony's digest; what it proves is that this version of the step
 * was prepared for this investigation, not that a person read it. If a run
 * can start from something that is not a person's confirmed step (a schedule,
 * a watcher, an API client that shows nothing), ADR-009 decision 5's "wrong
 * once" applies.
 *
 * What leaves is the list of ADR-009 decision 5, which holds ADR-007 decision
 * 6's list for a view an assistant reads. It names devices by id only and holds
 * no tenant identity, no billing or payment data and nothing a person typed.
 * If decision 5's list or the assistant plugin's Settings copy
 * (`ASSISTANT_PLUGIN.description`, src/lib/plugins/bundled.ts) changes, change
 * this together with them: `__tests__/assist-notice.test.ts` and
 * `assistant-models/__tests__/consent-copy.test.ts` pin the same facts.
 */
import { createHash } from "node:crypto";
import type { Ceremony } from "@/lib/gui/contract";
import type { ActionRequest, Fmt, Loaded } from "@/lib/gui/surface";
import { ANTHROPIC_HOST } from "@/lib/config/model-provider";
import { secretMatches } from "@/lib/security/constant-time";
import { ASSISTANT_OFF_REASON, ASSISTANT_UNKNOWN_REASON, assistantState } from "../assistant-state";
import { currentAssistedRun, type AssistedRun } from "../assisted-model";
import { operationsFailure, type OperationsFailure } from "../repository";

export type AssistedRunDestination = "none" | "provider";

/**
 * What the installation's harness sends outside MGM when a provider is
 * registered. Set to "provider" by A3-12, which registers the first harness
 * that reaches a model (`REGISTERED_HARNESS_KINDS` holds "provider"). The
 * start-up check reads it for the line it logs about a configured key
 * (`src/instrumentation.ts`), which is only logged when a key is set, and so
 * only when the provider is registered. The step itself follows the run's own
 * destination (`assistedRunFrom`).
 */
export const ASSISTED_RUN_DESTINATION: AssistedRunDestination = "provider";

export const ASSIST_PROVIDER_NAME = "Anthropic";

/** What a run sends to the provider (ADR-009 decision 5, "What leaves, per model call"). */
export const ASSIST_SENDS =
  "MGM's fixed instructions and tool definitions; the conversation so far; the investigation's readings, including each tenant meter's counter readings by device id, and values calculated from them; closed codes and citations; device types, dates and the time zone; the ids of the organization, community, microgrid, edges and devices, the ids of the investigation and its evidence records, and OpenEMS edge and component ids; and may include the names of the organization, community, microgrid and edges. Devices go by id only.";
/** What never leaves (ADR-009 decision 5, "What never leaves"). */
export const ASSIST_NEVER_SENDS =
  "Device names, tenant names, ids or contact details, billing or payment data, the EMS address or user name, staff ids, anything a person typed, and any credential.";
/** What the provider sees besides the content (ADR-009 decision 5). */
export const ASSIST_PROVIDER_SEES =
  "The installation's address, the time and size of each call, and the model requested.";
/** The retention line, with the claim ADR-009 marks unverified saying so where it stands. */
export const ASSIST_RETENTION =
  "How long Anthropic keeps a call is Anthropic's own terms. Unverified: content its safety systems flag may be kept longer than otherwise, up to two years.";

const NONE_STATEMENT =
  "MGM's own investigator runs over this investigation's stored readings, inside MGM. Nothing is sent to a model provider.";
const PROVIDER_STATEMENT = `Sending this investigation's data to ${ASSIST_PROVIDER_NAME} (${ANTHROPIC_HOST}), the model provider this installation uses, so its assistant can propose the result. Confirming sends it. Nothing is sent before you confirm.`;

/** What a step is for: the run it starts and the investigation it is for. */
export type AssistStepSubject = {
  readonly run: Pick<AssistedRun, "destination" | "provider">;
  readonly organizationId: string;
  readonly operationId: string;
};

/**
 * The digest of a step: SHA-256 over a fixed list that holds the destination,
 * the provider's name, host and model, each line of what is sent and kept, the
 * organization and the investigation. Whatever changes any of them changes
 * the digest, so a confirmation of the step as it was does not start the run
 * as it now is. It is the same text for the same step on every request and
 * in every process, with no clock or secret in it. Written with a version
 * (`mgm.assist-step.1`): if the list changes, bump it.
 */
export function assistStepDigest(subject: AssistStepSubject): string {
  const { run } = subject;
  return createHash("sha256")
    .update(
      JSON.stringify([
        "mgm.assist-step.1",
        run.destination,
        run.provider?.name ?? null,
        run.provider?.host ?? null,
        run.provider?.model ?? null,
        ASSIST_PROVIDER_NAME,
        ASSIST_SENDS,
        ASSIST_NEVER_SENDS,
        ASSIST_PROVIDER_SEES,
        ASSIST_RETENTION,
        subject.organizationId.toLowerCase(),
        subject.operationId.toLowerCase(),
      ]),
      "utf8"
    )
    .digest("hex");
}

export const ASSIST_CONFIRMATION_REQUIRED = "operations_assist_confirmation_required";
export const ASSIST_STEP_CHANGED = "operations_assist_step_changed";

/**
 * The refusal of a request that does not carry the digest of the step as it
 * now is, or null when it does. No confirmation, or one without a digest, is
 * 428 and starts nothing; a digest for another step (the model or the words
 * changed since the step was shown, or it was prepared for another
 * investigation) is 409, which the action prepares again on. Fixed text:
 * nothing the request sent comes back in it.
 */
export function checkAssistConfirmation(
  subject: AssistStepSubject,
  confirmation: { digest?: string } | undefined
): OperationsFailure | null {
  if (!confirmation || typeof confirmation.digest !== "string" || confirmation.digest === "") {
    return operationsFailure({
      status: 428,
      code: ASSIST_CONFIRMATION_REQUIRED,
      message:
        "Ask the assistant starts only from its confirmation step, which names the model provider and what is sent. Open the step, read it and confirm it.",
      field: "confirmation",
    });
  }
  if (!secretMatches(assistStepDigest(subject), confirmation.digest)) {
    return operationsFailure({
      status: 409,
      code: ASSIST_STEP_CHANGED,
      message:
        "What Ask the assistant would do has changed since you were shown it, or the step is for another investigation. Read the new step and confirm it again.",
      field: "confirmation",
    });
  }
  return null;
}

/**
 * The step for a destination. Pure: the same words for the same destination
 * and model. `model` is the model the run will use, named as a fact so the
 * person confirming sees which one; it is the installation's configuration
 * and never a person's or a model's text.
 */
export function assistCeremony(
  destination: AssistedRunDestination,
  fmt: Pick<Fmt, "text">,
  model?: string | null,
  digest?: string
): Ceremony {
  const text = (value: string) => fmt.text(value);
  if (destination === "none") {
    return { type: "ceremony", statement: NONE_STATEMENT, facts: [], warnings: [], acknowledgements: [], ...(digest ? { digest } : {}) };
  }
  return {
    type: "ceremony",
    ...(digest ? { digest } : {}),
    statement: PROVIDER_STATEMENT,
    facts: [
      { label: "Provider", value: text(`${ASSIST_PROVIDER_NAME} (${ANTHROPIC_HOST})`) },
      ...(model ? [{ label: "Model", value: text(model) }] : []),
      { label: "What is sent", value: text(ASSIST_SENDS) },
      { label: "Never sent", value: text(ASSIST_NEVER_SENDS) },
      { label: "The provider also sees", value: text(ASSIST_PROVIDER_SEES) },
    ],
    warnings: [ASSIST_RETENTION, "MGM stores only a closed record of the run, never what was sent or answered."],
    acknowledgements: [],
  };
}

/**
 * The action's `prepare`. It answers only while the assistant plugin is on for
 * the organization, so a step that says what will be sent is never shown for
 * an organization that has not turned it on; the route asks the gate again.
 * The step is for the run the installation would make now (`assistedRunFrom`):
 * the provider and its model when one is registered, "nothing is sent" when
 * not. It carries the digest the route requires back (`assistStepDigest`).
 */
export async function prepareAssist(
  req: ActionRequest,
  input?: { params: Record<string, string>; body: unknown }
): Promise<Loaded<Ceremony>> {
  if (req.organizationId === null) return { ok: false, status: 409, message: "The assistant is not available here." };
  const state = await assistantState(req.supabase, req.organizationId);
  if (state === "off") return { ok: false, status: 409, message: ASSISTANT_OFF_REASON };
  if (state === "unknown") return { ok: false, status: 503, message: ASSISTANT_UNKNOWN_REASON };
  const operationId = input?.params.operationId;
  if (typeof operationId !== "string") return { ok: false, status: 404, message: "No such investigation." };
  const run = await currentAssistedRun();
  const digest = assistStepDigest({ run, organizationId: req.organizationId, operationId });
  return { ok: true, model: assistCeremony(run.destination, req.fmt, run.provider?.model ?? null, digest) };
}
