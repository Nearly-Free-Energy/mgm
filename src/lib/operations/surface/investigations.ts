import "server-only";

/**
 * The loader of the `operations.investigations` view: one microgrid's stored
 * investigations, newest first (#133 A2-13).
 *
 * Read through `composeOperationsReader`, as the investigation view is: the
 * session and organization are checked and the plugin gate is not, so the
 * list stays readable while the plugin is off, and the host shows the gate's
 * notice with the start action disabled (the route refuses it, 409). The
 * microgrid is read through the caller's own client for its time zone, which
 * decides which day the start form begins at: yesterday there, the last
 * whole day.
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { resolveRequestedDay } from "@/lib/timezone/requested-day";
import { composeOperationsReader } from "../compose";
import { buildInvestigationsModel, INVESTIGATIONS_LIMIT } from "./investigations-model";
import { INVESTIGATION_REFUSALS, investigationRefusal } from "./refusals";

type MicrogridRow = { id: string; timezone: string | null };

export async function loadInvestigations(req: SurfaceRequest): Promise<Loaded<LoadedModel<"collection">>> {
  // `timezone` is in MICROGRID_PUBLIC_COLUMNS (src/lib/types/microgrid-columns.ts);
  // if it leaves that projection, revisit this select.
  const { data: microgrid, error } = await req.supabase
    .from("microgrids")
    .select("id, timezone")
    .eq("id", req.params.id)
    .maybeSingle<MicrogridRow>();
  if (error) return INVESTIGATION_REFUSALS.unavailable;
  if (!microgrid) return INVESTIGATION_REFUSALS.microgridNotFound;

  const composed = await composeOperationsReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return investigationRefusal(composed);
  try {
    const listed = await composed.data.operations.listInvestigations(microgrid.id, { limit: INVESTIGATIONS_LIMIT });
    if (!listed.ok) return investigationRefusal(listed);
    const { date } = resolveRequestedDay({ requested: null, stored: microgrid.timezone, now: req.now });
    return {
      ok: true,
      model: buildInvestigationsModel({
        microgridId: microgrid.id,
        investigations: listed.data,
        startDate: date,
        fmt: req.fmt,
      }),
    };
  } finally {
    await composed.data.dispose();
  }
}
