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
 * `ASSISTED_RUN_DESTINATION` says what the registered harness does today. It
 * is `"none"` while the only registered harness is the scripted double
 * (`REGISTERED_HARNESS_KINDS`, ../assisted-wiring.ts), which makes no call, so
 * the step says nothing leaves. `assisted-step.test.ts` fails when a harness
 * that reaches a model is registered while this still says `"none"`: the pull
 * request that registers one (A3-12) sets it to `"provider"`, and the step
 * then names Anthropic and what is sent. If a second provider can be chosen
 * for a run, the step names the one this run will use, and the list below
 * (what leaves) is checked against ADR-009 decision 5 again.
 *
 * What leaves is the list of ADR-009 decision 5, which holds ADR-007 decision
 * 6's list for a view an assistant reads. It names devices by id only and holds
 * no tenant identity, no billing or payment data and nothing a person typed.
 * If decision 5's list or the assistant plugin's Settings copy
 * (`ASSISTANT_PLUGIN.description`, src/lib/plugins/bundled.ts) changes, change
 * this together with them: `__tests__/assist-notice.test.ts` and
 * `assistant-models/__tests__/consent-copy.test.ts` pin the same facts.
 */
import type { Ceremony } from "@/lib/gui/contract";
import type { ActionRequest, Fmt, Loaded } from "@/lib/gui/surface";
import { ANTHROPIC_HOST } from "@/lib/config/model-provider";
import { ASSISTANT_OFF_REASON, ASSISTANT_UNKNOWN_REASON, assistantState } from "../assistant-state";

export type AssistedRunDestination = "none" | "provider";

/**
 * What the registered harness sends outside MGM. "none" for the scripted
 * double; A3-12 sets "provider".
 *
 * A3-12 must resolve #411 in the same pull request that sets "provider": the
 * step is `confirm: "confirm"`, which builds no digest, so a run started from
 * an operator client's `--yes` or a direct POST is not yet bound to the step
 * that names the provider and what is sent. Until #411 is decided and built,
 * that is harmless because nothing is sent; once this says "provider", the
 * consent copy's "the confirmation names the provider and what is sent" holds
 * only on the paths that show the step. If #411 is closed another way, revisit
 * this comment.
 */
export const ASSISTED_RUN_DESTINATION: AssistedRunDestination = "none";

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

/** The step for a destination. Pure: the same words for the same destination. */
export function assistCeremony(destination: AssistedRunDestination, fmt: Pick<Fmt, "text">): Ceremony {
  const text = (value: string) => fmt.text(value);
  if (destination === "none") {
    return { type: "ceremony", statement: NONE_STATEMENT, facts: [], warnings: [], acknowledgements: [] };
  }
  return {
    type: "ceremony",
    statement: PROVIDER_STATEMENT,
    facts: [
      { label: "Provider", value: text(`${ASSIST_PROVIDER_NAME} (${ANTHROPIC_HOST})`) },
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
 */
export async function prepareAssist(req: ActionRequest): Promise<Loaded<Ceremony>> {
  if (req.organizationId === null) return { ok: false, status: 409, message: "The assistant is not available here." };
  const state = await assistantState(req.supabase, req.organizationId);
  if (state === "off") return { ok: false, status: 409, message: ASSISTANT_OFF_REASON };
  if (state === "unknown") return { ok: false, status: 503, message: ASSISTANT_UNKNOWN_REASON };
  return { ok: true, model: assistCeremony(ASSISTED_RUN_DESTINATION, req.fmt) };
}
