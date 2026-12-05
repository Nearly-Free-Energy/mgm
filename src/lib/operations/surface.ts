import "server-only";

/**
 * What the operations plugin contributes to GUIs (src/lib/gui/surface.ts), its
 * first consumer (#133 A2-13; ADR-007 decisions 2 and 9): a microgrid's
 * investigations as the `operations.investigations` view, one stored
 * investigation as the `operations.investigation` view, the four actions that
 * write (`operations.start-investigation`, `operations.continue-investigation`,
 * `operations.cancel-investigation`, and the assistant's
 * `operations.assist-investigation`, #133 A3-8) and the plugin's own entity kind, `operations.operation`, so a path can name
 * an investigation and the host resolves it to its organization through
 * `operationOrganization` (./surface/investigation.ts).
 *
 * Both views are read through `composeOperationsReader`, which asks no plugin
 * gate, so a stored investigation stays readable while the plugin is off
 * (docs/investigation-evidence.md § 10); the host shows the gate's notice and
 * disables both actions then. Both are read only, from the database, and
 * show what is stored: no metering source is asked to load them.
 *
 * The investigation view is marked `agent: "read"` (A3-5, ADR-007 decision
 * 9) and is the one operations view that is: it is listed in
 * src/lib/gui/assistant-reads.ts, whose entry pins the keys written out in
 * ./surface/investigation-model.ts and the ext's schema id and key paths
 * (./surface/investigation-ext.ts) and keeps the unreadable-record and
 * unreadable-result lines. The list view is not marked and not listed, and
 * stays out of an assistant's reach. Reading is in the operator's own
 * session only: the entry sets no `agentClient`. The view's ext carries the
 * stored records' items as rows (A3-4) so that a citation has a value to
 * read; no renderer reads it, so the page is the sections it always was.
 * What these files emit reaches a model, so they are code-owned
 * (.github/CODEOWNERS): this file, ./surface/investigation.ts, the model,
 * ext, rows and names files, ./surface/refusals.ts and ../copy.ts.
 *
 * The list is attached to the microgrid as a tab. A plugin that is off is
 * left out of an entity's tabs, and this one is off for every organization
 * until a manager turns it on, so no tab shows before then. There is no
 * navigation entry: the tab and the links between the two views reach both.
 *
 * Its actions are its four write routes (RFC #259 § 3), all `humanOnly`, and
 * `targeted: false`: another plugin's view of a microgrid is no place to
 * start one, and the start form begins at the day the list's loader
 * supplies as prefill.
 *
 * The assist action (#133 A3-8) is the assistant's one run of a running
 * investigation. It is offered on the investigation's page only while the
 * assistant plugin is on for the organization (the loader reads its
 * state, ./surface/investigation.ts), and `available()` answers
 * `ASSISTANT_OFF_REASON` (./assistant-state.ts) when it is off, so a stale page
 * or a catalog read cannot enable it. The assist route's own 409 carries the
 * gate's generic text, since `DISABLED_MESSAGES` has no entry for the assistant
 * plugin; the two differ in words, not in effect. If an assistant entry is
 * added there, use it here too.
 * It is an `external` action and a ceremony: its confirmation step names the
 * model provider, the model and what a run sends (./surface/assist-notice.ts,
 * ADR-009 decision 5: the assistant plugin's switch is the one consent, and each
 * send is a person's confirmed click), says nothing is sent while the run is the
 * scripted double (no provider registered), and carries the digest that the
 * route requires back (#411).
 * It is human only and `targeted: false`. The start action's `assist` field
 * asks for it at the start (./schemas.ts). The page offers it only while the
 * investigation has no run and the organization's cap has room, and shows the
 * run as a section under it, `operations.investigation-run` (A3-10). The harness is
 * the model provider's while one is registered and the scripted double while none
 * is (./assisted-model.ts).
 *
 * `repeat`: starting is "unsafe". The create function takes no request key
 * (evidence E4), so a second identical send makes a second running
 * investigation, which the database bounds at 10 per microgrid
 * (`operation_running_limit`); a key on the route would make it "keyed" (no
 * route takes one yet, #259). Cancelling is "safe": the second send is
 * refused (409 `operation_not_running`) and writes nothing, as
 * src/lib/gui/__tests__/repeat/operations.ts sends it to show. Continuing is
 * "safe" for the same reason once it has finished the investigation, and
 * before that it makes a record only when none is stored (a second send
 * after a waiting day reads again and stores nothing), so no second send
 * writes a second of anything. Asking the assistant is "safe" too: the
 * database holds one run per investigation, so a second send is refused
 * (409 `agent_run_exists`, or `operation_not_running` once the first
 * finished it) and writes nothing, as repeat/operations.ts sends it to show.
 */
import type { ActionRequest, Contribution } from "@/lib/gui/surface";
import { OPERATION_ENTITY_KIND, OPERATIONS_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { askStateOf } from "./assistant-run";
import { ASSISTANT_OFF_REASON, ASSISTANT_UNKNOWN_REASON, assistantState } from "./assistant-state";
import { composeOperationsReader } from "./compose";
import { ASSIST_RUN_EXISTS_REASON, ASSIST_RUN_UNKNOWN_REASON, RUN_CAP_SPENT_WORDS } from "./copy";
import { ASSIST_STEP_CHANGED, prepareAssist } from "./surface/assist-notice";
import {
  ASSIST_INVESTIGATION_BODY_VERSION,
  AssistInvestigationBody,
  CANCEL_INVESTIGATION_BODY_VERSION,
  CancelInvestigationBody,
  CONTINUE_INVESTIGATION_BODY_VERSION,
  ContinueInvestigationBody,
  START_INVESTIGATION_BODY_VERSION,
  StartInvestigationBody,
} from "./schemas";
import { INVESTIGATION_EXAMPLES } from "./surface/investigation-examples";
import { INVESTIGATION_RUN_EXAMPLES } from "./surface/investigation-run-examples";
import { loadInvestigationRun } from "./surface/investigation-run";
import { INVESTIGATION_RUN_KEYS } from "./surface/investigation-run-model";
import { loadInvestigation, operationOrganization } from "./surface/investigation";
import { InvestigationExt, INVESTIGATION_EXT_SCHEMA } from "./surface/investigation-ext";
import { INVESTIGATION_KEYS } from "./surface/investigation-model";
import { INVESTIGATIONS_EXAMPLES } from "./surface/investigations-examples";
import { loadInvestigations } from "./surface/investigations";
import { INVESTIGATIONS_KEYS } from "./surface/investigations-model";
import {
  ASSIST_INVESTIGATION_ACTION,
  CANCEL_INVESTIGATION_ACTION,
  CONTINUE_INVESTIGATION_ACTION,
  INVESTIGATION_RUN_VIEW,
  INVESTIGATION_VIEW,
  INVESTIGATIONS_VIEW,
  START_INVESTIGATION_ACTION,
} from "./surface/names";

/**
 * Whether Ask the assistant can be offered, for each id: the assistant plugin
 * must be on for the organization the action is offered in
 * (./assistant-state.ts), the investigation must have no run yet and the
 * organization's cap must have room (the run record, ./assistant-run.ts).
 * True for an id, or the reason. A state that cannot be read is a reason too,
 * so the action is not offered on a guess. The route asks the gate again (a
 * write, with its own codes) and the database decides the run and the cap
 * again in its own lock, so this only saves a person a click.
 */
async function assistAvailable(req: ActionRequest, ids: string[]): Promise<Record<string, true | string>> {
  if (req.organizationId === null) {
    return Object.fromEntries(ids.map((id) => [id, "The assistant is not available here."]));
  }
  const state = await assistantState(req.supabase, req.organizationId);
  if (state !== "on") {
    const reason = state === "off" ? ASSISTANT_OFF_REASON : ASSISTANT_UNKNOWN_REASON;
    return Object.fromEntries(ids.map((id) => [id, reason]));
  }
  const composed = await composeOperationsReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return Object.fromEntries(ids.map((id) => [id, ASSIST_RUN_UNKNOWN_REASON]));
  try {
    const answers: Record<string, true | string> = {};
    for (const id of ids) {
      const history = await composed.data.operations.getAssistantRunHistory(id);
      const ask = askStateOf(history.ok ? history.data : null);
      answers[id] =
        ask === "none" ? true : ask === "exists" ? ASSIST_RUN_EXISTS_REASON : ask === "spent" ? RUN_CAP_SPENT_WORDS : ASSIST_RUN_UNKNOWN_REASON;
    }
    return answers;
  } finally {
    await composed.data.dispose();
  }
}

export const OPERATIONS_SURFACE: Contribution = {
  plugin: OPERATIONS_PLUGIN_NAME,
  views: [
    {
      id: INVESTIGATIONS_VIEW,
      kind: "collection",
      path: "/microgrids/[id]/investigations",
      params: { id: "microgrid" },
      entity: "id",
      // After Operations (metering.site-day, order 10), the other tab of a microgrid.
      attach: { to: "microgrid", order: 90, hint: "tab" },
      cost: "db",
      declares: { keys: INVESTIGATIONS_KEYS },
      examples: INVESTIGATIONS_EXAMPLES,
      load: loadInvestigations,
    },
    {
      id: INVESTIGATION_VIEW,
      kind: "record",
      path: "/microgrids/[id]/investigations/[operationId]",
      params: { id: "microgrid", operationId: OPERATION_ENTITY_KIND },
      entity: "operationId",
      cost: "db",
      // Readable by an assistant, as listed in src/lib/gui/assistant-reads.ts (#133 A3-5).
      agent: "read",
      declares: { keys: INVESTIGATION_KEYS },
      // The stored records' items as rows (./surface/investigation-ext.ts): what the
      // assistant entry pins with the keys. No renderer reads it yet.
      ext: { schema: INVESTIGATION_EXT_SCHEMA, zod: InvestigationExt },
      examples: INVESTIGATION_EXAMPLES,
      load: loadInvestigation,
    },
    {
      // The assistant's run of the investigation, a section under its page (#133 A3-10):
      // harness, model configuration, figures, outcome, the result's source and the
      // organization's run count against the cap. NOT marked for an assistant and not
      // on src/lib/gui/assistant-reads.ts, so the read interface withholds it and what an
      // assistant reads of the investigation does not change.
      id: INVESTIGATION_RUN_VIEW,
      kind: "record",
      path: "/microgrids/[id]/investigations/[operationId]/run",
      params: { id: "microgrid", operationId: OPERATION_ENTITY_KIND },
      entity: "operationId",
      // A section of the investigation's view, below its page. A section is listed while
      // the plugin is off (the host shows the gate's notice), as stored runs stay readable.
      attach: { to: { view: INVESTIGATION_VIEW }, order: 10, hint: "section" },
      cost: "db",
      declares: { keys: INVESTIGATION_RUN_KEYS },
      examples: INVESTIGATION_RUN_EXAMPLES,
      load: loadInvestigationRun,
    },
  ],
  actions: [
    // No confirmation: the form is the day, which the route checks has ended,
    // and starting writes only a new investigation, which Cancel ends.
    {
      ...START_INVESTIGATION_ACTION,
      target: "microgrid",
      input: StartInvestigationBody,
      inputVersion: START_INVESTIGATION_BODY_VERSION,
      method: "POST",
      path: "/api/microgrids/[id]/investigations",
      bind: { path: { id: "microgrid" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "unsafe",
      targeted: false,
      // Its form starts at the day the list's loader supplies.
      startsFrom: "view",
    },
    // No confirmation: it finishes what the person already started, from what
    // is stored, and writes nothing a Cancel does not end.
    {
      ...CONTINUE_INVESTIGATION_ACTION,
      target: OPERATION_ENTITY_KIND,
      input: ContinueInvestigationBody,
      inputVersion: CONTINUE_INVESTIGATION_BODY_VERSION,
      method: "POST",
      path: "/api/microgrids/[id]/investigations/[operationId]/continue",
      bind: { path: { id: "microgrid", operationId: OPERATION_ENTITY_KIND } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      startsFrom: "any",
    },
    // A ceremony, and an external one (#411, #133 A3-12): it spends the
    // investigation's one assistant run, which sends data to the model provider
    // when one is registered, and its step names the provider, the model and what
    // is sent (./surface/assist-notice.ts, ADR-009 decision 5: one switch, each
    // send a person's confirmed click). It is a ceremony, with nothing to tick
    // or type, so that the host sends the step's digest with its confirmation and
    // the route requires it: a request without the step (a direct POST, a
    // terminal --yes, which a ceremony does not take) starts no run, and the
    // host prepares the step again when what it names has changed. A stop leaves
    // it running for Continue or Cancel. Writes only through the same result
    // function as Continue, which checks form and citations.
    {
      ...ASSIST_INVESTIGATION_ACTION,
      target: OPERATION_ENTITY_KIND,
      input: AssistInvestigationBody,
      inputVersion: ASSIST_INVESTIGATION_BODY_VERSION,
      method: "POST",
      path: "/api/microgrids/[id]/investigations/[operationId]/assist",
      bind: { path: { id: "microgrid", operationId: OPERATION_ENTITY_KIND } },
      risk: "external",
      confirm: "ceremony",
      prepare: prepareAssist,
      // The route's 409 for a step whose model or wording changed since it was shown (assisted-compose.ts).
      prepareAgainOn: [ASSIST_STEP_CHANGED],
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      // Its form needs nothing a view supplies (the ids are in the path), as Continue's and Cancel's do.
      startsFrom: "any",
      available: assistAvailable,
    },
    // One confirmation: cancelling ends the investigation for good, and its
    // day needs a new one. Not destructive: what was captured is kept.
    {
      ...CANCEL_INVESTIGATION_ACTION,
      target: OPERATION_ENTITY_KIND,
      input: CancelInvestigationBody,
      inputVersion: CANCEL_INVESTIGATION_BODY_VERSION,
      method: "POST",
      path: "/api/microgrids/[id]/investigations/[operationId]/cancel",
      bind: { path: { id: "microgrid", operationId: OPERATION_ENTITY_KIND } },
      risk: "write",
      confirm: "confirm",
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      startsFrom: "any",
    },
  ],
  entities: [{ kind: OPERATION_ENTITY_KIND, organizationOf: operationOrganization }],
};
