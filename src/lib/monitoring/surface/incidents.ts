import "server-only";

/**
 * The loader of the `monitoring.incidents` view: one microgrid's stored
 * incidents, open first and then the newest (MON 6, #473; RFC #454 § 7.1).
 *
 * Read through `composeMonitoringReader`, which settles the session and the
 * organization and asks no plugin gate, so the list stays readable while
 * Monitoring is off (§ 4.9); the host shows the gate's notice then. The
 * microgrid (its zone) and the gateways' names are read with the person's
 * own client (./reads.ts). Nothing is read live.
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { composeMonitoringReader } from "../compose";
import { buildIncidentsModel, INCIDENTS_LIMIT } from "./incidents-model";
import { readGatewayNames, readMicrogrid } from "./reads";
import { MONITORING_REFUSALS, monitoringLoadRefusal } from "./refusals";

export async function loadIncidents(req: SurfaceRequest): Promise<Loaded<LoadedModel<"collection">>> {
  let microgrid;
  try {
    microgrid = await readMicrogrid(req.supabase, req.params.id);
  } catch {
    return MONITORING_REFUSALS.unavailable;
  }
  if (!microgrid) return MONITORING_REFUSALS.microgridNotFound;

  const composed = await composeMonitoringReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return monitoringLoadRefusal(composed);
  try {
    const listed = await composed.data.monitoring.listIncidents(microgrid.id, { limit: INCIDENTS_LIMIT });
    if (!listed.ok) return monitoringLoadRefusal(listed);
    let gatewayNames;
    try {
      gatewayNames = await readGatewayNames(req.supabase, listed.data.flatMap((i) => (i.subject_edge_id ? [i.subject_edge_id] : [])));
    } catch {
      return MONITORING_REFUSALS.unavailable;
    }
    return {
      ok: true,
      model: buildIncidentsModel({
        microgridId: microgrid.id,
        timezone: microgrid.timezone,
        incidents: listed.data,
        gatewayNames,
        fmt: req.fmt,
      }),
    };
  } finally {
    await composed.data.dispose();
  }
}
