import "server-only";

/**
 * The loader of the `operations.investigation-run` view: the assistant's run
 * of one stored investigation (#133 A3-10).
 *
 * Read through `composeOperationsReader`, as the investigation's own loader
 * is: the person's session and organization are checked, the plugin gate is
 * not, so a run's record stays readable while the plugin is off, as the
 * investigation does. Every read goes through the caller's own client, and the
 * table's `FOR SELECT` policy decides what is visible: nothing is read on the
 * service role and nothing is written. The run's starter, the trace's events
 * and every figure other than the ones shown are left in the database.
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { assistantState } from "../assistant-state";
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
    // The assistant's state is read only where the page says what to do next with no run: a running
    // investigation the assistant was not asked about. A state that cannot be read is off, as the
    // investigation's loader reads it, so the page does not tell a person to use what it does not offer.
    const { investigation, run } = found.data;
    const assistant =
      investigation.status === "running" && run === null ? (await assistantState(req.supabase, req.organizationId)) === "on" : true;
    return {
      ok: true,
      model: buildInvestigationRunModel({ history: found.data, assistant, nowMs: Date.now(), fmt: req.fmt }),
    };
  } finally {
    await composed.data.dispose();
  }
}
