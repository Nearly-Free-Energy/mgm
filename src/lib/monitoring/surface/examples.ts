import "server-only";

/**
 * Fixtures for Monitoring's views and watchers (MON 6, #473), so every GUI
 * can be tested against them and gui-surface.test.ts checks them as a
 * loader's answer. Built at import the way the loaders and watchers build
 * them, with a fixed clock and the same pure models. Synthetic: no real
 * organization, site, gateway or reading.
 */
import type { ActionRef, Id, ModelBase, ModelOf, ViewKind } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { ActionLink, LoadedModel, SignalOut } from "@/lib/gui/surface";
import type { MonitoringIncident, MonitoringRule } from "@/lib/types/domain";
import { MONITORING_DISABLED_MESSAGE } from "../errors";
import { createDetectorRegistry } from "../registry";
import { buildCheckingSignals } from "./checking-signals-model";
import { buildIncidentModel } from "./incident-model";
import { buildIncidentsModel } from "./incidents-model";
import { buildIncidentSignals } from "./incidents-signals-model";
import { INCIDENT_VIEW, INCIDENTS_VIEW, RULES_VIEW, SET_RULE_ACTION } from "./names";
import { buildRulesModel } from "./rules-model";

const fmt = createFmt({ locale: "en-GB" });
const ORG = "0e730000-0000-4000-8000-000000000001";
const MG = { id: "0e730000-0000-4000-8002-000000000001", name: "Example site", timezone: "Africa/Kampala" };
const OTHER_MG = { id: "0e730000-0000-4000-8002-000000000002", name: "Hillside", timezone: "Africa/Kampala" };
const EDGE = "0e730000-0000-4000-8003-000000000001";
const NOW = new Date("2026-12-09T12:00:00Z");
const id = (n: number) => `0e730000-0000-4000-8005-${String(n).padStart(12, "0")}`;

function incident(n: number, over: Partial<MonitoringIncident> = {}): MonitoringIncident {
  return {
    id: id(n),
    org_id: ORG,
    microgrid_id: MG.id,
    detector: "grid-outage",
    subject_edge_id: null,
    subject_device_id: null,
    severity: "warn",
    started_at: "2026-12-09T09:54:00Z",
    opened_at: "2026-12-09T10:00:00Z",
    escalated_at: null,
    resolved_at: null,
    resolution: null,
    facts: { voltageV: 0, floorV: 50, readings: 3 },
    ...over,
  };
}

const OPEN_OUTAGE = incident(1);
const OPEN_GATEWAY = incident(2, {
  detector: "gateway-offline",
  subject_edge_id: EDGE,
  severity: "critical",
  started_at: "2026-12-09T11:20:00Z",
  opened_at: "2026-12-09T11:26:00Z",
  facts: { readings: 3 },
});
const RECOVERED = incident(3, {
  started_at: "2026-12-08T17:02:00Z",
  opened_at: "2026-12-08T17:08:00Z",
  resolved_at: "2026-12-08T19:13:00Z",
  resolution: "recovered",
  facts: { voltageV: 231.4, restoreV: 100, readings: 3, durationMs: 7_500_000 },
});
const UNCHECKED = incident(4, {
  detector: "gateway-offline",
  started_at: "2026-12-07T02:00:00Z",
  opened_at: "2026-12-07T02:06:00Z",
  resolved_at: "2026-12-07T09:00:00Z",
  resolution: "unchecked",
  severity: "critical",
  facts: { readings: 3 },
});
const LOW_CHARGE = incident(5, {
  detector: "battery-charge",
  severity: "critical",
  started_at: "2026-12-09T02:10:00Z",
  opened_at: "2026-12-09T02:16:00Z",
  escalated_at: "2026-12-09T05:40:00Z",
  facts: { socPct: 19, levelPct: 20, readings: 3 },
});
/**
 * A meter voltage summary (MON 7, #474) and three synthetic meters' own
 * incidents behind it, named "Meter 1" to "Meter 3": one critical, one
 * still low at warn, one back.
 */
const meterDevice = (n: number) => `0e730000-0000-4000-8004-${String(n).padStart(12, "0")}`;
const LOW_METERS = incident(6, {
  detector: "meter-voltage",
  severity: "critical",
  started_at: "2026-12-09T06:02:00Z",
  opened_at: "2026-12-09T06:06:00Z",
  escalated_at: "2026-12-09T06:30:00Z",
  facts: { meters: 3, voltageV: 191.2, levelV: 196, readings: 2 },
});
const meterIncident = (n: number, over: Partial<MonitoringIncident>) =>
  incident(10 + n, {
    detector: "meter-voltage",
    subject_device_id: meterDevice(n),
    started_at: "2026-12-09T06:02:00Z",
    opened_at: "2026-12-09T06:06:00Z",
    facts: { voltageV: 203.5, levelV: 207, readings: 2 },
    ...over,
  });
const SUMMARY_METERS = [
  { incident: meterIncident(1, { severity: "critical", escalated_at: "2026-12-09T06:30:00Z", facts: { voltageV: 191.2, levelV: 196, readings: 2 } }), name: "Meter 1" },
  { incident: meterIncident(2, {}), name: "Meter 2" },
  {
    incident: meterIncident(3, {
      resolved_at: "2026-12-09T08:10:00Z",
      resolution: "recovered",
      facts: { voltageV: 222.4, restoreV: 216, readings: 2, durationMs: 7_200_000 },
    }),
    name: "Meter 3",
  },
];
const GATEWAYS = new Map([[EDGE, "pi2"]]);

const RULE_IDS: Readonly<Record<string, string>> = {
  "grid-outage": "000000000001",
  "gateway-offline": "000000000002",
  "battery-charge": "000000000003",
  "battery-voltage": "000000000004",
  "meter-voltage": "000000000005",
};
const rule = (detector: string, enabled: boolean, params: Record<string, number | number[]>): MonitoringRule => ({
  id: `0e730000-0000-4000-8006-${RULE_IDS[detector]}`,
  microgrid_id: MG.id,
  detector,
  enabled,
  params,
  created_at: "2026-12-01T08:00:00Z",
  updated_at: "2026-12-02T08:00:00Z",
  updated_by: null,
});
const detectors = createDetectorRegistry().list();

/** A loader's action link as the host resolves it for a person: labelled, enabled unless the plugin is off. */
const resolveLink =
  (disabled: boolean) =>
  (link: ActionLink): ActionRef => ({
    ...link,
    label: link.label ?? SET_RULE_ACTION.title,
    ...(disabled ? { enabled: false, reason: MONITORING_DISABLED_MESSAGE } : { enabled: true }),
  });

/** The fields the host fills on every model. */
function hostFields<K extends ViewKind>(
  view: Id,
  kind: K,
  loaded: { links?: ModelBase<K, ActionLink, unknown>["links"]; notice?: ModelBase<K, ActionLink, unknown>["notice"] },
  disabled: boolean,
) {
  return {
    type: "view" as const,
    view,
    kind,
    org: ORG,
    trail: [{ label: MG.name, href: `/microgrids/${MG.id}` as const }],
    links: loaded.links ?? [],
    attached: [] as [],
    // The gate's notice, then the view's own, as shownNotice in src/lib/gui/host/server/view.ts joins them.
    ...(disabled
      ? { notice: { tone: "warning" as const, text: loaded.notice ? `${MONITORING_DISABLED_MESSAGE} ${loaded.notice.text}` : MONITORING_DISABLED_MESSAGE } }
      : loaded.notice
        ? { notice: loaded.notice }
        : {}),
  };
}

const MICROGRID_ENTITY = { kind: "microgrid" as const, id: MG.id, label: MG.name };

function collectionReceived(view: Id, loaded: LoadedModel<"collection">, disabled = false): ModelOf<"collection"> {
  const ref = resolveLink(disabled);
  const { empty } = loaded.body;
  return {
    ...loaded,
    ...hostFields(view, "collection", loaded, disabled),
    entity: MICROGRID_ENTITY,
    actions: loaded.actions.map(ref),
    body: {
      ...loaded.body,
      rows: loaded.body.rows.map((row) => ({ ...row, actions: row.actions.map(ref) })),
      empty: { title: empty.title, ...(empty.text ? { text: empty.text } : {}), ...(empty.action ? { action: ref(empty.action) } : {}) },
    },
  };
}

function recordReceived(
  view: Id,
  loaded: LoadedModel<"record">,
  entity: { kind: "microgrid" | "monitoring.incident"; id: string; label: string },
  disabled = false,
): ModelOf<"record"> {
  return {
    ...loaded,
    ...hostFields(view, "record", loaded, disabled),
    entity: loaded.entity ?? entity,
    actions: loaded.actions.map(resolveLink(disabled)),
  };
}

const incidentEntity = (id: string, label: string) => ({ kind: "monitoring.incident" as const, id, label });

/** The incidents list as the loader returns it: open ones first, then the ended ones; and none. */
export const INCIDENTS_LOADED_EXAMPLES: readonly LoadedModel<"collection">[] = [
  buildIncidentsModel({
    microgridId: MG.id,
    timezone: MG.timezone,
    incidents: [OPEN_GATEWAY, OPEN_OUTAGE, RECOVERED, UNCHECKED],
    gatewayNames: GATEWAYS,
    fmt,
  }),
  buildIncidentsModel({ microgridId: MG.id, timezone: MG.timezone, incidents: [], gatewayNames: new Map(), fmt }),
];

export const INCIDENTS_EXAMPLES: readonly ModelOf<"collection">[] = [
  collectionReceived(INCIDENTS_VIEW, INCIDENTS_LOADED_EXAMPLES[0]),
  collectionReceived(INCIDENTS_VIEW, INCIDENTS_LOADED_EXAMPLES[1]),
  // While Monitoring is off: stored incidents are still listed, with the gate's notice.
  collectionReceived(INCIDENTS_VIEW, INCIDENTS_LOADED_EXAMPLES[0], true),
];

/**
 * One incident as the loader returns it: open with its notices, ended with
 * its length, ended unchecked with Notifying off, counts that could not be
 * read, a battery charge incident at its reserve, whose escalation time
 * is its last level change, and a meter voltage summary listing its three
 * synthetic meters (MON 7, #474).
 */
export const INCIDENT_LOADED_EXAMPLES: readonly LoadedModel<"record">[] = [
  buildIncidentModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    incident: OPEN_GATEWAY,
    gatewayName: "pi2",
    lastCheckedAt: "2026-12-09T11:58:00Z",
    notices: { kind: "counts", rows: [{ event: "opened", notices: 1, pending: 0, sent: 2, failed: 0, dropped: 0 }] },
    notifyingOn: true,
    fmt,
  }),
  buildIncidentModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    incident: RECOVERED,
    gatewayName: null,
    lastCheckedAt: null,
    notices: {
      kind: "counts",
      rows: [
        { event: "opened", notices: 1, pending: 0, sent: 2, failed: 0, dropped: 0 },
        { event: "resolved", notices: 1, pending: 0, sent: 1, failed: 1, dropped: 0 },
      ],
    },
    notifyingOn: true,
    fmt,
  }),
  buildIncidentModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    incident: UNCHECKED,
    gatewayName: null,
    lastCheckedAt: null,
    notices: { kind: "off" },
    notifyingOn: false,
    fmt,
  }),
  buildIncidentModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    incident: OPEN_OUTAGE,
    gatewayName: null,
    lastCheckedAt: null,
    notices: { kind: "unreadable" },
    notifyingOn: true,
    fmt,
  }),
  buildIncidentModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    incident: LOW_CHARGE,
    gatewayName: null,
    lastCheckedAt: "2026-12-09T11:58:00Z",
    notices: {
      kind: "counts",
      rows: [
        { event: "opened", notices: 1, pending: 0, sent: 2, failed: 0, dropped: 0 },
        { event: "escalated", notices: 1, pending: 0, sent: 2, failed: 0, dropped: 0 },
      ],
    },
    notifyingOn: true,
    fmt,
  }),
  buildIncidentModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    incident: LOW_METERS,
    gatewayName: null,
    lastCheckedAt: "2026-12-09T11:58:00Z",
    notices: {
      kind: "counts",
      rows: [
        { event: "opened", notices: 1, pending: 0, sent: 2, failed: 0, dropped: 0 },
        { event: "escalated", notices: 1, pending: 0, sent: 2, failed: 0, dropped: 0 },
      ],
    },
    notifyingOn: true,
    meters: SUMMARY_METERS,
    fmt,
  }),
];

export const INCIDENT_EXAMPLES: readonly ModelOf<"record">[] = [
  recordReceived(INCIDENT_VIEW, INCIDENT_LOADED_EXAMPLES[0], incidentEntity(OPEN_GATEWAY.id, "Gateway pi2 offline")),
  recordReceived(INCIDENT_VIEW, INCIDENT_LOADED_EXAMPLES[1], incidentEntity(RECOVERED.id, "Grid outage")),
  recordReceived(INCIDENT_VIEW, INCIDENT_LOADED_EXAMPLES[2], incidentEntity(UNCHECKED.id, "Metering backend unreadable")),
  recordReceived(INCIDENT_VIEW, INCIDENT_LOADED_EXAMPLES[3], incidentEntity(OPEN_OUTAGE.id, "Grid outage")),
  recordReceived(INCIDENT_VIEW, INCIDENT_LOADED_EXAMPLES[4], incidentEntity(LOW_CHARGE.id, "Low battery charge")),
  recordReceived(INCIDENT_VIEW, INCIDENT_LOADED_EXAMPLES[5], incidentEntity(LOW_METERS.id, "Low meter voltage")),
  // While Monitoring is off: a stored incident is still shown, with the gate's notice.
  recordReceived(INCIDENT_VIEW, INCIDENT_LOADED_EXAMPLES[1], incidentEntity(RECOVERED.id, "Grid outage"), true),
];

/**
 * The rules as the loader returns them: a stored grid outage rule beside the
 * gateway check on its defaults and the battery rules with no levels
 * entered; every rule off, with no gateway and Notifying off; a grid outage
 * whose restore level is above what a site's supply may reach, with its
 * warning; stored battery rules and a meter voltage rule, the battery voltage one warned that the check has
 * had no usable pack voltage since it was saved; and a battery rule on a
 * microgrid with no battery device the check can read.
 */
export const RULES_LOADED_EXAMPLES: readonly LoadedModel<"record">[] = [
  buildRulesModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    rules: [rule("grid-outage", true, { floorV: 60, restoreV: 120, confirmations: 4, quietMinutes: 45 })],
    detectors,
    notifyingOn: true,
    hasGateway: true,
    lastCheckedAt: "2026-12-09T11:58:00Z",
    fmt,
  }),
  buildRulesModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    rules: [
      rule("gateway-offline", false, { confirmations: 3, quietMinutes: 30 }),
      rule("grid-outage", false, { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 }),
    ],
    detectors,
    notifyingOn: false,
    hasGateway: false,
    lastCheckedAt: null,
    fmt,
  }),
  buildRulesModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    rules: [rule("grid-outage", true, { floorV: 50, restoreV: 260, confirmations: 3, quietMinutes: 30 })],
    detectors,
    notifyingOn: true,
    hasGateway: true,
    lastCheckedAt: "2026-12-09T11:58:00Z",
    fmt,
  }),
  buildRulesModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    rules: [
      rule("battery-charge", true, { levelsPct: [60, 40, 30], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 3, quietMinutes: 30 }),
      rule("battery-voltage", true, { warnV: 48, criticalV: 46, cutoffV: 44, confirmations: 3, quietMinutes: 30 }),
      rule("meter-voltage", true, { warnV: 207, criticalV: 196, restoreV: 216, confirmations: 3, quietMinutes: 30 }),
    ],
    detectors,
    notifyingOn: true,
    hasGateway: true,
    lastCheckedAt: "2026-12-09T11:58:00Z",
    batterySource: true,
    coverage: [
      { detector: "battery-charge", subjects: 1, usable: 1, last_reading_at: "2026-12-09T11:58:00Z", last_usable_at: "2026-12-09T11:58:00Z" },
      { detector: "battery-voltage", subjects: 1, usable: 0, last_reading_at: "2026-12-09T11:58:00Z", last_usable_at: null },
      { detector: "meter-voltage", subjects: 4, usable: 4, last_reading_at: "2026-12-09T11:58:00Z", last_usable_at: "2026-12-09T11:58:00Z" },
    ],
    fmt,
  }),
  buildRulesModel({
    organizationId: ORG,
    microgridId: MG.id,
    timezone: MG.timezone,
    rules: [rule("battery-charge", true, { levelsPct: [], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 3, quietMinutes: 30 })],
    detectors,
    notifyingOn: true,
    hasGateway: true,
    lastCheckedAt: null,
    batterySource: false,
    coverage: [],
    fmt,
  }),
];

export const RULES_EXAMPLES: readonly ModelOf<"record">[] = RULES_LOADED_EXAMPLES.map((loaded) => recordReceived(RULES_VIEW, loaded, MICROGRID_ENTITY));

/** Three open incidents, critical first. */
export const INCIDENTS_SIGNAL_EXAMPLES: readonly SignalOut[] = buildIncidentSignals({
  incidents: [OPEN_OUTAGE, OPEN_GATEWAY, LOW_CHARGE],
  microgrids: new Map([[MG.id, MG]]),
  gatewayNames: GATEWAYS,
  fmt,
});

/** A microgrid whose checking stopped, and one with no gateway, both on their default rules. */
export const CHECKING_SIGNAL_EXAMPLES: readonly SignalOut[] = buildCheckingSignals({
  microgrids: [
    { ...MG, createdAt: "2026-11-01T08:00:00Z", hasGateway: true },
    { ...OTHER_MG, createdAt: "2026-11-02T08:00:00Z", hasGateway: false },
  ],
  rules: [],
  detectors,
  health: [
    { microgrid_id: MG.id, last_evaluated_at: "2026-12-09T11:30:00Z", last_attempt_at: "2026-12-09T11:30:00Z" },
    { microgrid_id: OTHER_MG.id, last_evaluated_at: null, last_attempt_at: null },
  ],
  meteringOn: true,
  now: NOW,
  fmt,
});
