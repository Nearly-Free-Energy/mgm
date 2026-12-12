import "server-only";

/**
 * The `monitoring.incidents` watcher's load (MON 6, #473; RFC #454 § 7.1).
 * The host runs it only for staff of the organization and only while
 * Monitoring is on for it. It reads stored rows only: the organization's
 * open incidents through `composeMonitoringReader` (the person's own client,
 * under the incidents table's policy), and the microgrids' and gateways'
 * names (./reads.ts). A read that fails throws, so the host lists the
 * watcher as unchecked rather than as nothing to do.
 */
import { MAX_SIGNALS_PER_SOURCE, type SignalOut, type SurfaceRequest } from "@/lib/gui/surface";
import { composeMonitoringReader } from "../compose";
import { buildIncidentSignals } from "./incidents-signals-model";
import { INCIDENTS_SIGNAL } from "./names";
import { readGatewayNames, readOrganizationMicrogrids } from "./reads";

export async function loadIncidentSignals(req: SurfaceRequest): Promise<SignalOut[]> {
  const composed = await composeMonitoringReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) throw new Error(`${INCIDENTS_SIGNAL}: ${composed.code}`);
  try {
    const open = await composed.data.monitoring.listOpenIncidents({ limit: MAX_SIGNALS_PER_SOURCE });
    if (!open.ok) throw new Error(`${INCIDENTS_SIGNAL}: ${open.code}`);
    if (!open.data.length) return [];
    const microgrids = await readOrganizationMicrogrids(req.supabase, req.organizationId);
    const gatewayNames = await readGatewayNames(req.supabase, open.data.flatMap((i) => (i.subject_edge_id ? [i.subject_edge_id] : [])));
    return buildIncidentSignals({
      incidents: open.data,
      microgrids: new Map(microgrids.map((m) => [m.id, m])),
      gatewayNames,
      fmt: req.fmt,
    });
  } finally {
    await composed.data.dispose();
  }
}
