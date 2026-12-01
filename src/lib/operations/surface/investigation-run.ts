import "server-only";

/**
 * The loader of the `operations.investigation-run` view: the assistant's run
 * of one stored investigation (#133 A3-10).
 *
 * Read through `composeOperationsReader`, as the investigation's own loader
 * is: the person's session and organization are checked, the plugin gate is
 * not, so a run's record stays readable while the plugin is off, as the
 * investigation does. Both reads go through the caller's own client, and the
 * table's `FOR SELECT` policy decides what is visible: nothing is read on the
 * service role and nothing is written. The run's starter, the trace's events
 * and every figure other than the ones shown are left in the database.
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { composeOperationsReader } from "../compose";
import { buildInvestigationRunModel } from "./investigation-run-model";
import { INVESTIGATION_REFUSALS, investigationRefusal } from "./refusals";

export async function loadInvestigationRun(req: SurfaceRequest): Promise<Loaded<LoadedModel<"record">>> {
  // The host resolved the microgrid and the investigation to req.organizationId
  // first (resolveSegments in dispatchView), and the investigation must belong
  // to the microgrid in the path, as the investigation's loader checks. If the
  // host starts checking that, this is redundant.
  const composed = await composeOperationsReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return investigationRefusal(composed);
  try {
    const found = await composed.data.operations.getAssistantRunHistory(req.params.operationId);
    if (!found.ok) return investigationRefusal(found);
    if (found.data.investigation.microgridId !== req.params.id.toLowerCase()) return INVESTIGATION_REFUSALS.notFound;
    return {
      ok: true,
      model: buildInvestigationRunModel({ history: found.data, nowMs: Date.now(), fmt: req.fmt }),
    };
  } finally {
    await composed.data.dispose();
  }
}
