import "server-only";

/**
 * The loader of the `monitoring.incident` view, and the organization lookup
 * of the `monitoring.incident` entity kind (MON 6, #473; RFC #454 § 4.7,
 * § 4.9, § 7.1).
 *
 * It reads the stored incident through `composeMonitoringReader`
 * (../compose.ts): the session and organization are checked, the plugin
 * gate is not, so a stored incident stays readable while Monitoring is off
 * (§ 4.9); the host shows the gate's notice then. While it is open, the
 * page shows when the microgrid was last checked (the reader's `health`,
 * times only). Its notices are Notifying's counts, read with the person's
 * own client (./reads.ts): "Notifying is off" while it is. A meter voltage
 * summary lists its meters' own incidents (the reader's listMeterIncidents,
 * stored rows) and their names (readDeviceNames, the person's own client
 * under the devices staff policy); a meter's own incident names its meter
 * the same way (MON 7, #474). Nothing is read live and nothing is written.
 */
import type { InstallationRequest, Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { NOTIFYING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { UUID_RE } from "@/lib/plugins/state";
import { composeMonitoringReader } from "../compose";
import { buildIncidentModel } from "./incident-model";
import { pluginOn, readDeviceNames, readGatewayNames, readMicrogrid, readNotices } from "./reads";
import { MONITORING_REFUSALS, monitoringLoadRefusal } from "./refusals";

export async function loadIncident(req: SurfaceRequest): Promise<Loaded<LoadedModel<"record">>> {
  // The host resolved the microgrid and the incident to req.organizationId
  // first (resolveSegments in dispatchView), the reader checks the
  // organization again, and the incident must belong to the microgrid in the
  // path: the host checks an organization for a plugin's own kind, not that
  // it sits under the segment above it. If the host starts checking that,
  // this is redundant.
  const composed = await composeMonitoringReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return monitoringLoadRefusal(composed);
  try {
    const found = await composed.data.monitoring.getIncident(req.params.incidentId);
    if (!found.ok) return monitoringLoadRefusal(found);
    const incident = found.data;
    if (incident.microgrid_id !== req.params.id.toLowerCase()) return MONITORING_REFUSALS.notFound;

    // A meter voltage summary's meters (none for any other incident).
    const listed = await composed.data.monitoring.listMeterIncidents(incident);
    if (!listed.ok) return monitoringLoadRefusal(listed);
    const meterIds = [...listed.data.map((m) => m.subject_device_id!), ...(incident.subject_device_id ? [incident.subject_device_id] : [])];

    let microgrid;
    let gatewayNames;
    let meterNames;
    try {
      microgrid = await readMicrogrid(req.supabase, incident.microgrid_id);
      gatewayNames = await readGatewayNames(req.supabase, incident.subject_edge_id ? [incident.subject_edge_id] : []);
      meterNames = await readDeviceNames(req.supabase, meterIds);
    } catch {
      return MONITORING_REFUSALS.unavailable;
    }
    if (!microgrid) return MONITORING_REFUSALS.microgridNotFound;

    // Asked only for an open incident, the one shown with when it was last checked.
    let lastCheckedAt: string | null = null;
    if (incident.resolved_at === null) {
      const health = await composed.data.monitoring.health();
      if (!health.ok) return monitoringLoadRefusal(health);
      lastCheckedAt = health.data.find((row) => row.microgrid_id === microgrid.id)?.last_evaluated_at ?? null;
    }

    const notifyingOn = await pluginOn(req.supabase, req.organizationId, NOTIFYING_PLUGIN_NAME);
    return {
      ok: true,
      model: buildIncidentModel({
        organizationId: req.organizationId,
        microgridId: microgrid.id,
        timezone: microgrid.timezone,
        incident,
        gatewayName: incident.subject_edge_id ? gatewayNames.get(incident.subject_edge_id) ?? null : null,
        lastCheckedAt,
        notices: await readNotices(req.supabase, req.organizationId, incident.id, notifyingOn),
        notifyingOn: notifyingOn === true,
        meters: listed.data.map((m) => ({ incident: m, name: meterNames.get(m.subject_device_id!) ?? null })),
        meterName: incident.subject_device_id ? meterNames.get(incident.subject_device_id) ?? null : null,
        fmt: req.fmt,
      }),
    };
  } finally {
    await composed.data.dispose();
  }
}

/**
 * The organization of one incident, for the `monitoring.incident` entity
 * kind, or null when the caller cannot see it. Read through the caller's own
 * client: the incidents table's `FOR SELECT` policy answers
 * `user_can_access_microgrid` for the incident's microgrid, so an incident
 * of another organization, or of a microgrid the caller does not reach, is
 * not there to read. Only `org_id` is selected. It asks no plugin gate and
 * no capability, so an incident resolves while Monitoring is off. A failed
 * read throws, which the host answers as unavailable, not as a missing page.
 * If the policy changes to need more than the microgrid, revisit.
 */
export async function incidentOrganization(req: InstallationRequest, incidentId: string): Promise<string | null> {
  if (!UUID_RE.test(incidentId)) return null;
  const { data, error } = await req.supabase
    .from("monitoring_incidents")
    .select("org_id")
    .eq("id", incidentId)
    .maybeSingle<{ org_id: string }>();
  if (error) throw new Error("monitoring: the incident could not be read");
  return data?.org_id ?? null;
}
