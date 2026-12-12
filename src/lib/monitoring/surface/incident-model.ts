/**
 * incident-model.ts — one stored incident, as a `record` view model
 * (`monitoring.incident`, MON 6, #473; RFC #454 § 4.3, § 4.7, § 4.9, § 7.1).
 *
 * Pure: no server-only import, no clock, no I/O. Every string a renderer
 * shows is built here from the stored row and fixed copy (./copy.ts): what
 * the incident is about, its state and severity, when its condition began,
 * when it was opened, escalated and ended and how long it lasted, what the
 * detector read (its facts: numbers only), and, while it is open, when the
 * microgrid was last checked (RFC § 4.9: an open incident is shown with the
 * time it was last checked, which matters most while checking has stopped).
 *
 * Its notices are counts per event from Notifying
 * (fn_notifying_source_counts, read by the loader with the person's own
 * client): how many were handed over and how their deliveries stand,
 * never to whom. While Notifying is off for the organization the section
 * says so instead (RFC § 7.1), whatever was sent before.
 *
 * It leads to that day's Operations page and to the microgrid's
 * investigations, where a person looks into the day, and, while Notifying is
 * on, to the person's own subscriptions: pages of other plugins, given as
 * references with an href in its fields; its LinkRefs are Monitoring's own
 * pages, the incidents and the rules. It offers no action: an incident is
 * never closed by hand (RFC § 7.1).
 */
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import { MONITORING_INCIDENT_ENTITY_KIND } from "@/lib/plugins/bundled";
import { dayKeyInZone } from "@/lib/timezone/day-key";
import type { MonitoringIncident } from "@/lib/types/domain";
import { conditionOf, durationText } from "./copy";
import { incidentState, lengthMs, monitoringLinks, zoneOf } from "./incidents-model";
import { incidentHref, investigationsHref, operationsDayHref, subscriptionsHref } from "./names";

/** One event's notices, as fn_notifying_source_counts answers them. */
export type NoticeCounts = { event: string; notices: number; pending: number; sent: number; failed: number; dropped: number };

/**
 * What the notices section shows: Notifying off; the counts, which may be
 * none; or counts that could not be read.
 */
export type NoticesShown = { kind: "off" } | { kind: "counts"; rows: readonly NoticeCounts[] } | { kind: "unreadable" };

/** The events a notice is handed over for, in order (RFC § 4.6). */
const EVENTS = [
  { event: "opened", key: "notices_opened", label: "When it opened" },
  { event: "escalated", key: "notices_escalated", label: "When it escalated" },
  { event: "resolved", key: "notices_resolved", label: "When it ended" },
] as const;

/** Every field key the view emits. */
export const INCIDENT_KEYS = [
  "state",
  "severity",
  "condition",
  "started",
  "opened",
  "escalated",
  "ended",
  "length",
  "last_checked",
  "voltage",
  "floor",
  "restore",
  "charge",
  "pack_voltage",
  "level",
  "ends_above",
  "readings",
  "notices",
  ...EVENTS.map((e) => e.key),
  "subscriptions",
  "day",
  "investigations",
] as const;

export const NOTIFYING_OFF_TEXT = "Notifying is off for this organization, so no notices are sent; this incident shows only in MGM.";
export const NO_NOTICES_TEXT = "No notices were handed over for this incident.";
export const NOTICES_UNREADABLE_TEXT = "The notices could not be counted right now.";

type Section = LoadedModel<"record">["body"]["sections"][number];
type Field = Section["fields"][number];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One event's line: the notices, then their deliveries by status, the zero ones left out. */
export function noticeLine(row: NoticeCounts): string {
  const deliveries = [
    row.sent ? `${row.sent} sent` : "",
    row.pending ? `${row.pending} waiting` : "",
    row.failed ? `${row.failed} failed` : "",
    row.dropped ? `${row.dropped} not sent` : "",
  ].filter(Boolean);
  return `${plural(row.notices, "notice", "notices")}${deliveries.length ? `: ${deliveries.join(", ")}` : ", nobody to send it to"}`;
}

function noticeFields(shown: NoticesShown, fmt: Fmt): Field[] {
  if (shown.kind === "off") return [{ key: "notices", label: "Notices", value: fmt.text(NOTIFYING_OFF_TEXT) }];
  if (shown.kind === "unreadable") return [{ key: "notices", label: "Notices", value: fmt.text(NOTICES_UNREADABLE_TEXT) }];
  const byEvent = new Map(shown.rows.map((row) => [row.event, row]));
  const fields = EVENTS.flatMap(({ event, key, label }) => {
    const row = byEvent.get(event);
    return row ? [{ key, label, value: fmt.text(noticeLine(row)) }] : [];
  });
  return fields.length ? fields : [{ key: "notices", label: "Notices", value: fmt.text(NO_NOTICES_TEXT) }];
}

/**
 * What escalated_at means on the page. A battery charge incident escalates
 * at each level it falls through, warn ones included, and each moves
 * escalated_at (fn_monitoring_apply, 20261213100000 header item 4), so for
 * it the time is the last level change, not when it became critical; its
 * severity says that. Other detectors escalate at most once.
 */
export const escalatedLabel = (detector: string) => (detector === "battery-charge" ? "Last level change" : "Escalated");

const number = (facts: Record<string, unknown>, key: string): number | null =>
  typeof facts[key] === "number" && Number.isFinite(facts[key]) ? (facts[key] as number) : null;

/** What the detector read, from the incident's facts (numbers only, closed per detector). */
function factFields(incident: MonitoringIncident, fmt: Fmt): Field[] {
  const facts = (incident.facts ?? {}) as Record<string, unknown>;
  const fields: Field[] = [];
  const voltage = number(facts, "voltageV");
  if (voltage !== null) fields.push({ key: "voltage", label: "Highest grid phase", value: fmt.number(voltage, "V") });
  const floor = number(facts, "floorV");
  if (floor !== null) fields.push({ key: "floor", label: "Outage below", value: fmt.number(floor, "V") });
  const restore = number(facts, "restoreV");
  if (restore !== null) fields.push({ key: "restore", label: "Back at", value: fmt.number(restore, "V") });
  const charge = number(facts, "socPct");
  if (charge !== null) fields.push({ key: "charge", label: "Charge read", value: fmt.percent(charge) });
  const packV = number(facts, "packV");
  if (packV !== null) fields.push({ key: "pack_voltage", label: "Pack voltage", value: fmt.number(packV, "V") });
  const levelPct = number(facts, "levelPct");
  if (levelPct !== null) fields.push({ key: "level", label: "Level crossed", value: fmt.percent(levelPct) });
  const levelV = number(facts, "levelV");
  if (levelV !== null) fields.push({ key: "level", label: "Level crossed", value: fmt.number(levelV, "V") });
  const endsAbove = number(facts, "restorePct");
  if (endsAbove !== null) fields.push({ key: "ends_above", label: "Ends above", value: fmt.percent(endsAbove) });
  const readings = number(facts, "readings");
  if (readings !== null) fields.push({ key: "readings", label: "Checks in a row", value: fmt.number(readings) });
  return fields;
}

export function buildIncidentModel({
  organizationId,
  microgridId,
  timezone,
  incident,
  gatewayName,
  lastCheckedAt,
  notices,
  notifyingOn,
  fmt,
}: {
  organizationId: string;
  microgridId: string;
  timezone: string | null;
  incident: MonitoringIncident;
  /** The MGM name of the gateway it is about, or null (none, or removed). */
  gatewayName: string | null;
  /** The microgrid's last evaluation (fn_monitoring_health), or null when it has none; shown while the incident is open. */
  lastCheckedAt: string | null;
  notices: NoticesShown;
  notifyingOn: boolean;
  fmt: Fmt;
}): LoadedModel<"record"> {
  const zone = zoneOf(timezone);
  const condition = conditionOf(incident, gatewayName);
  const state = incidentState(incident);
  const length = lengthMs(incident);

  const summary: Field[] = [
    { key: "state", label: "State", value: fmt.status("monitoringIncident", state) },
    { key: "severity", label: "Severity", value: fmt.status("signalSeverity", incident.severity) },
    { key: "condition", label: "Condition", value: fmt.text(condition) },
    { key: "started", label: "Began", value: fmt.datetime(incident.started_at, zone) },
    { key: "opened", label: "Opened", value: fmt.datetime(incident.opened_at, zone) },
    ...(incident.escalated_at
      ? [{ key: "escalated", label: escalatedLabel(incident.detector), value: fmt.datetime(incident.escalated_at, zone) }]
      : []),
    ...(incident.resolved_at ? [{ key: "ended", label: "Ended", value: fmt.datetime(incident.resolved_at, zone) }] : []),
    ...(length !== null ? [{ key: "length", label: "Lasted", value: fmt.text(durationText(length)) }] : []),
    ...(state === "open"
      ? [
          {
            key: "last_checked",
            label: "Last checked",
            value: lastCheckedAt ? fmt.datetime(lastCheckedAt, zone) : fmt.text("Not checked yet"),
          },
        ]
      : []),
  ];

  const day = dayKeyInZone(new Date(incident.started_at), zone);
  const microgrid = (label: string, href: `/${string}`) => fmt.ref({ kind: "microgrid", id: microgridId, label, href });
  // Other plugins' pages, as references with an href: a LinkRef goes only to
  // Monitoring's own pages (monitoringLinks in ./incidents-model.ts).
  const lookInto: Field[] = [
    { key: "day", label: "That day", value: microgrid(`Operations on ${fmt.date(day).text}`, operationsDayHref(microgridId, day)) },
    { key: "investigations", label: "Investigate", value: microgrid("This microgrid's investigations", investigationsHref(microgridId)) },
  ];
  const told: Field[] = notifyingOn
    ? [
        {
          key: "subscriptions",
          label: "Your notifications",
          value: fmt.ref({ kind: "organization", id: organizationId, label: "Choose what you are told", href: subscriptionsHref(organizationId) }),
        },
      ]
    : [];

  const read = factFields(incident, fmt);
  return {
    title: condition,
    entity: { kind: MONITORING_INCIDENT_ENTITY_KIND, id: incident.id, label: condition, href: incidentHref(microgridId, incident.id) },
    ...(state === "unchecked" ? { subtitle: "Ended when checking stopped, not because the site was seen to recover." } : {}),
    actions: [],
    links: monitoringLinks({ microgridId, incidents: true }),
    body: {
      sections: [
        { fields: summary },
        ...(read.length ? [{ title: "What was read", fields: read }] : []),
        { title: "Notices", fields: [...noticeFields(notices, fmt), ...told] },
        { title: "Look into it", fields: lookInto },
      ],
    },
  };
}
