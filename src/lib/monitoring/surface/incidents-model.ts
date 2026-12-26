/**
 * incidents-model.ts — a microgrid's incidents, open first and then the
 * newest, as a `collection` view model (`monitoring.incidents`, MON 6,
 * #473; RFC #454 § 7.1).
 *
 * Pure: no server-only import, no clock, no I/O. A row is one stored
 * incident: what it is about, whether it is open, its severity, when its
 * condition began and ended and how long it lasted, leading to its own
 * page. It shows what is stored and nothing live, so it reads the same while
 * Monitoring is off. It offers no action: an incident is never closed by
 * hand (RFC § 7.1); it resolves when its condition does, or as unchecked
 * when checking stopped. A person who wants quiet changes the rule, which
 * the Rules link leads to, or their subscription.
 */
import type { LinkRef } from "@/lib/gui/contract";
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import { MONITORING_INCIDENT_ENTITY_KIND } from "@/lib/plugins/bundled";
import type { MonitoringIncident } from "@/lib/types/domain";
import { isSupportedTimezone } from "@/lib/validation/timezone";
import { conditionOf, durationText } from "./copy";
import { LINKS, incidentHref, incidentsHref, rulesHref } from "./names";

/** Every cell key the view emits. */
export const INCIDENTS_KEYS = ["condition", "state", "severity", "started", "ended", "length"] as const;

export const INCIDENTS_TITLE = "Incidents";

/**
 * At most this many, open first and then the newest: the reader's own cap
 * on a list (LIST_LIMIT_MAX in ../reader.ts), under the host's row cap. A
 * microgrid with more shows its open and newest ones; if that matters, page
 * with `next`.
 */
export const INCIDENTS_LIMIT = 200;

type Row = LoadedModel<"collection">["body"]["rows"][number];

/** The zone to show times in: the microgrid's own, or UTC for one this installation cannot format. */
export const zoneOf = (tz: string | null) => (tz !== null && isSupportedTimezone(tz) ? tz : "UTC");

/** An incident's state for the `monitoringIncident` status map: open, recovered, or ended unchecked. */
export function incidentState(incident: Pick<MonitoringIncident, "resolved_at" | "resolution">): "open" | "recovered" | "unchecked" {
  if (incident.resolved_at === null) return "open";
  return incident.resolution === "unchecked" ? "unchecked" : "recovered";
}

/**
 * How long a resolved incident's condition lasted: the outage's length the
 * detector recorded (`durationMs`, from the first reading of the condition
 * to the first of its recovery), else the stored start to the resolve. An
 * open incident's length is not given: it is still going on.
 */
export function lengthMs(incident: Pick<MonitoringIncident, "facts" | "started_at" | "resolved_at">): number | null {
  if (incident.resolved_at === null) return null;
  const facts = incident.facts as Record<string, unknown> | null;
  const recorded = facts && typeof facts.durationMs === "number" && Number.isFinite(facts.durationMs) ? facts.durationMs : null;
  if (recorded !== null) return recorded;
  const ms = Date.parse(incident.resolved_at) - Date.parse(incident.started_at);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/**
 * The links Monitoring's pages of a microgrid give each other: its rules,
 * and back to its incidents. Only Monitoring's own pages are LinkRefs
 * (gui-surface.test.ts check 7); a page of another plugin, such as the
 * Operations day or the person's subscriptions, is a field whose value is a
 * reference with an href (./incident-model.ts, ./rules-model.ts).
 */
export function monitoringLinks({ microgridId, incidents = false, rules = true }: { microgridId: string; incidents?: boolean; rules?: boolean }): LinkRef[] {
  return [
    ...(incidents ? [{ id: LINKS.incidents, label: "All incidents", href: incidentsHref(microgridId) }] : []),
    ...(rules ? [{ id: LINKS.rules, label: "Rules", href: rulesHref(microgridId) }] : []),
  ];
}

export function buildIncidentsModel({
  microgridId,
  timezone,
  incidents,
  gatewayNames,
  fmt,
}: {
  microgridId: string;
  timezone: string | null;
  /** Open first, then the newest, as the reader lists them. */
  incidents: readonly MonitoringIncident[];
  /** The MGM names of the gateways the incidents are about, by edge id. */
  gatewayNames: ReadonlyMap<string, string>;
  fmt: Fmt;
}): LoadedModel<"collection"> {
  const zone = zoneOf(timezone);
  const rows: Row[] = incidents.map((incident) => {
    const condition = conditionOf(incident, incident.subject_edge_id ? gatewayNames.get(incident.subject_edge_id) ?? null : null);
    const length = lengthMs(incident);
    return {
      id: incident.id,
      entity: { kind: MONITORING_INCIDENT_ENTITY_KIND, id: incident.id, label: condition },
      href: incidentHref(microgridId, incident.id),
      cells: {
        condition: fmt.text(condition),
        state: fmt.status("monitoringIncident", incidentState(incident)),
        severity: fmt.status("signalSeverity", incident.severity),
        started: fmt.datetime(incident.started_at, zone),
        ended: incident.resolved_at ? fmt.datetime(incident.resolved_at, zone) : fmt.empty(),
        length: length === null ? fmt.empty() : fmt.text(durationText(length)),
      },
      actions: [],
    };
  });
  return {
    title: INCIDENTS_TITLE,
    actions: [],
    links: monitoringLinks({ microgridId }),
    body: {
      columns: [
        { key: "condition", label: "Condition", type: "text", priority: 1 },
        { key: "state", label: "State", type: "status", priority: 1 },
        { key: "severity", label: "Severity", type: "status", priority: 2 },
        { key: "started", label: "Began", type: "datetime", priority: 1 },
        { key: "ended", label: "Ended", type: "datetime", priority: 2 },
        { key: "length", label: "Lasted", type: "text", priority: 3 },
      ],
      rows,
      empty: {
        title: "No incidents",
        text: "Monitoring records an incident when this microgrid loses the grid, or a gateway or the metering backend stops reporting, on several checks in a row, and ends it when the site recovers. Its rules are under Rules.",
      },
    },
  };
}
