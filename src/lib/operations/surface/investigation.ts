import "server-only";

/**
 * The loader of the `operations.investigation` view, and the organization
 * lookup of the `operations.operation` entity kind (#133 A2-13; ADR-007
 * decision 9).
 *
 * It reads the stored investigation through `composeOperationsReader`
 * (../compose.ts): the person's session and organization are checked, the
 * plugin gate is not, so a stored investigation stays readable while the
 * plugin is off (evidence § 10). The host still shows the gate's notice
 * then, and disables the Cancel action. Nothing is read live: no metering
 * source is asked, and nothing is written.
 *
 * A running investigation also reads the assistant plugin's state (through
 * the caller's own client), so it can offer Ask the assistant only while the
 * assistant is on (#133 A3-8), and its run record, so it offers it only while
 * the investigation has no run and the organization's cap has room (A3-10).
 * What the page says of the run is its own view, `operations.investigation-run`
 * (./investigation-run.ts), which an assistant does not read.
 *
 * Only a refusal's closed reason leaves a snapshot (evidenceShown in
 * ./investigation-model.ts), and a refusal carries fixed copy
 * (./refusals.ts).
 */
import type { Loaded, LoadedModel, InstallationRequest, SurfaceRequest } from "@/lib/gui/surface";
import { UUID_RE } from "@/lib/plugins/state";
import { askStateOf, type AskState } from "../assistant-run";
import { assistantState } from "../assistant-state";
import { composeOperationsReader } from "../compose";
import type { OperationsReaderContract } from "../repository";
import { buildInvestigationModel, evidenceShown } from "./investigation-model";
import { INVESTIGATION_REFUSALS, investigationRefusal } from "./refusals";

export async function loadInvestigation(req: SurfaceRequest): Promise<Loaded<LoadedModel<"record">>> {
  // The host resolved the microgrid and the investigation to req.organizationId
  // first (resolveSegments in dispatchView), the capability checks the
  // organization again, and the investigation must belong to the microgrid in
  // the path: the host checks an organization for a plugin's own kind, not
  // that it sits under the segment above it. If the host starts checking
  // that, this is redundant.
  const composed = await composeOperationsReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return investigationRefusal(composed);
  try {
    const found = await composed.data.operations.getInvestigation(req.params.operationId);
    if (!found.ok) return investigationRefusal(found);
    const { investigation, evidence } = found.data;
    if (investigation.microgridId !== req.params.id.toLowerCase()) return INVESTIGATION_REFUSALS.notFound;
    // Asked only for a running investigation, the one that can be asked about.
    const assistant = investigation.status === "running" && (await assistantOn(req));
    return {
      ok: true,
      model: buildInvestigationModel({
        investigation,
        evidence: evidence.map(evidenceShown),
        fmt: req.fmt,
        assistant,
        // Ask the assistant only while it has no run here and the organization's cap has room.
        ask: assistant ? await askState(composed.data.operations, investigation.id) : "none",
      }),
    };
  } finally {
    await composed.data.dispose();
  }
}

/**
 * What the run record says about asking (../assistant-run.ts): read through
 * the same reader, with the caller's own client. A read that fails is
 * `unknown`, so the page does not offer Ask on a guess; the route and the
 * database decide again when it is sent.
 */
async function askState(
  operations: Pick<OperationsReaderContract, "getAssistantRunHistory">,
  operationId: string
): Promise<AskState> {
  const history = await operations.getAssistantRunHistory(operationId);
  return askStateOf(history.ok ? history.data : null);
}

/**
 * Whether the assistant plugin is on for the request's organization, so the
 * page offers Ask the assistant only then (./assistant-state.ts); a state that
 * cannot be read is off, so the action is not offered on a guess, and the
 * route asks the gate again. An assistant reading the view does not see the
 * actions (readForAssistant strips them), but `result_note` is not stripped and
 * its wording depends on this state (the line about the assistant, for a
 * running investigation that holds a record). That discloses nothing: a read
 * by an assistant already means the assistant plugin is on for the
 * organization. If the loader is ever read for an assistant that must not
 * learn the plugin's state, revisit `result_note` as well as the actions.
 */
async function assistantOn(req: SurfaceRequest): Promise<boolean> {
  return (await assistantState(req.supabase, req.organizationId)) === "on";
}

/**
 * The organization of one investigation, for the `operations.operation`
 * entity kind, or null when the caller cannot see it. Read through the
 * caller's own client: the `operations` table's `FOR SELECT` policy answers
 * `user_can_access_microgrid` for the operation's microgrid, so an
 * investigation of another organization, or of a microgrid the caller does
 * not reach, is not there to read. Only `org_id` is selected. It asks no
 * plugin gate and no capability (the gate is asked by the host for the
 * organization it returns), and the investigation's own plugin state does
 * not change what it answers, so an investigation resolves while the plugin
 * is off. A failed read throws, which the host answers as unavailable, not
 * as a missing page. If the policy changes to need more than the microgrid,
 * or the table is renamed, revisit.
 */
export async function operationOrganization(req: InstallationRequest, operationId: string): Promise<string | null> {
  if (!UUID_RE.test(operationId)) return null;
  const { data, error } = await req.supabase
    .from("operations")
    .select("org_id")
    .eq("id", operationId)
    .maybeSingle<{ org_id: string }>();
  if (error) throw new Error(error.message);
  return data?.org_id ?? null;
}
