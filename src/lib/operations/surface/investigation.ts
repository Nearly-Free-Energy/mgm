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
 * Only a refusal's closed reason leaves a snapshot (evidenceShown in
 * ./investigation-model.ts), and a refusal carries fixed copy
 * (./refusals.ts).
 */
import type { Loaded, LoadedModel, InstallationRequest, SurfaceRequest } from "@/lib/gui/surface";
import { UUID_RE } from "@/lib/plugins/state";
import { composeOperationsReader } from "../compose";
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
    return {
      ok: true,
      model: buildInvestigationModel({ investigation, evidence: evidence.map(evidenceShown), fmt: req.fmt }),
    };
  } finally {
    await composed.data.dispose();
  }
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
