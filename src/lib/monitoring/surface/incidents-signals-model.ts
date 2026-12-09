/**
 * The signals of the `monitoring.incidents` watcher (MON 6, #473; RFC #454
 * § 7.1): one per open incident of the organization, from stored rows only,
 * critical first and then the longest open, at most MAX_SIGNALS_PER_SOURCE.
 *
 * Each names the microgrid and the condition and leads to the incident's
 * page; its time is the incident's opening, which does not move between
 * polls. Its severity is the incident's own, on the ladder signals and
 * notices share (RFC § 4.6). Fixed copy (./copy.ts): a gateway by its MGM
 * name, never a meter's or a tenant's.
 *
 * Decision 9 (RFC § 7.1, accepted 8 December 2026): with Monitoring on, an
 * offline gateway shows twice in the first release, as Metering's live
 * `metering.edge-status` signal (now, for this viewer) and as this
 * watcher's incident (since when, for everyone). Neither watcher reads the
 * other, and nothing here leaves a gateway-offline incident out. If the
 * decision is revisited after the parallel run, this is where the
 * incident's signal would give way, or Metering's.
 *
 * Pure: no server-only import, no I/O, no clock.
 */
import { MAX_SIGNALS_PER_SOURCE, type Fmt, type SignalOut } from "@/lib/gui/surface";
import { MONITORING_INCIDENT_ENTITY_KIND } from "@/lib/plugins/bundled";
import type { MonitoringIncident } from "@/lib/types/domain";
import { conditionOf } from "./copy";
import { zoneOf } from "./incidents-model";
import { incidentHref } from "./names";

export type WatchedMicrogrid = { id: string; name: string; timezone: string | null };

const rank = (severity: string) => (severity === "critical" ? 0 : severity === "warn" ? 1 : 2);

export function buildIncidentSignals({
  incidents,
  microgrids,
  gatewayNames,
  fmt,
}: {
  /** The organization's open incidents. */
  incidents: readonly MonitoringIncident[];
  microgrids: ReadonlyMap<string, WatchedMicrogrid>;
  gatewayNames: ReadonlyMap<string, string>;
  fmt: Fmt;
}): SignalOut[] {
  return incidents
    .filter((incident) => incident.resolved_at === null)
    .sort((a, b) => rank(a.severity) - rank(b.severity) || a.opened_at.localeCompare(b.opened_at) || a.id.localeCompare(b.id))
    .slice(0, MAX_SIGNALS_PER_SOURCE)
    .map((incident): SignalOut => {
      const microgrid = microgrids.get(incident.microgrid_id);
      const condition = conditionOf(incident, incident.subject_edge_id ? gatewayNames.get(incident.subject_edge_id) ?? null : null);
      const severity = incident.severity === "critical" ? "critical" : incident.severity === "warn" ? "warn" : "info";
      return {
        id: incident.id,
        kind: "alarm",
        severity,
        title: `${microgrid?.name ?? "A microgrid"}: ${condition}`,
        facts: [fmt.datetime(incident.started_at, zoneOf(microgrid?.timezone ?? null))],
        entity: { kind: MONITORING_INCIDENT_ENTITY_KIND, id: incident.id, label: condition },
        href: incidentHref(incident.microgrid_id, incident.id),
        at: new Date(incident.opened_at).toISOString(),
      };
    });
}
