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
 * A meter voltage summary (MON 7, #474; decision 10) lists its meters in a
 * section of its own, one field per meter incident keyed `meter_<incident
 * id>` (a meter that went low twice while the summary stayed open has two;
 * the view declares the prefix, which also keeps any assistant mark off
 * this view), open ones first, then the newest: each meter by its MGM name, read by the loader with the person's
 * own client under the devices staff policy ("(removed)" when it cannot be
 * read), with its own incident's state, severity, voltage and times. A
 * meter's own incident, reached by its URL, names its meter the same way.
 * Mail and signals never name a meter; this page names it to staff of the
 * microgrid only.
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
  "meters_low",
  "meters_silent",
  "meters",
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
 * severity says that. A meter voltage summary escalates also when more
 * meters go low at the same severity (MON 7, #474; mailed only when its
 * severity rises), so for it the time is the last change of level or of
 * count. Other incidents escalate at most once.
 */
export function escalatedLabel(detector: string, summary = false): string {
  if (detector === "battery-charge") return "Last level change";
  if (detector === "meter-voltage" && summary) return "Last change of level or count";
  return "Escalated";
}

/** One meter of a meter voltage summary: its own incident, and its MGM name, or null when it cannot be read. */
export type SummaryMeter = { incident: MonitoringIncident; name: string | null };

/** A meter's name as shown: its MGM name, or "(removed)" when it cannot be read. */
const meterName = (name: string | null) => name?.trim() || "(removed)";

const number = (facts: Record<string, unknown>, key: string): number | null =>
  typeof facts[key] === "number" && Number.isFinite(facts[key]) ? (facts[key] as number) : null;

/** What the detector read, from the incident's facts (numbers only, closed per detector). */
function factFields(incident: MonitoringIncident, fmt: Fmt): Field[] {
  const facts = (incident.facts ?? {}) as Record<string, unknown>;
  const fields: Field[] = [];
  const meters = incident.detector === "meter-voltage";
  const count = number(facts, "meters");
  if (count !== null) {
    // While open, the count of the last change (an opening or escalation)
    // at the level crossed: a recovery does not update it (meter-voltage.ts).
    const label = incident.resolved_at ? "Meters read at the end" : "Meters below the level, at last change";
    fields.push({ key: "meters_low", label, value: fmt.number(count) });
  }
  const silent = number(facts, "metersSilent");
  if (silent !== null && silent > 0) {
    fields.push({ key: "meters_silent", label: "Low meters that stopped reporting", value: fmt.number(silent) });
  }
  const voltage = number(facts, "voltageV");
  const voltageLabel = !meters ? "Highest grid phase" : count !== null ? "Lowest meter voltage" : "Voltage read";
  if (voltage !== null) fields.push({ key: "voltage", label: voltageLabel, value: fmt.number(voltage, "V") });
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
  meters = [],
  meterName: ownMeter = null,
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
  /** For a meter voltage summary, its meters' own incidents, with their names (MON 7, #474). */
  meters?: readonly SummaryMeter[];
  /** For a meter's own incident, its meter's MGM name, or null when it cannot be read. */
  meterName?: string | null;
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
      ? [
          {
            key: "escalated",
            label: escalatedLabel(incident.detector, incident.subject_device_id === null),
            value: fmt.datetime(incident.escalated_at, zone),
          },
        ]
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
  // A meter's line: its own incident's state and severity, the voltage it
  // last recorded, and when it began and ended.
  const meterLine = (own: MonitoringIncident) => {
    const facts = (own.facts ?? {}) as Record<string, unknown>;
    const volts = number(facts, "voltageV");
    const parts = [
      `${own.resolved_at ? (own.resolution === "unchecked" ? "Ended unchecked" : "Back") : "Low"}, ${own.severity}`,
      ...(volts !== null ? [`${fmt.number(volts, "V").text} read`] : []),
      `began ${fmt.datetime(own.started_at, zone).text}`,
      ...(own.resolved_at ? [`ended ${fmt.datetime(own.resolved_at, zone).text}`] : []),
    ];
    return parts.join("; ");
  };
  // Keyed by the meter's own incident, not its device: a meter that went low
  // again while the summary stayed open has two incidents in it.
  const meterFields: Field[] = meters.map((m) => ({
    key: `meter_${m.incident.id}`,
    label: meterName(m.name),
    value: fmt.text(meterLine(m.incident)),
  }));
  const ownMeterFields: Field[] =
    incident.detector === "meter-voltage" && incident.subject_device_id !== null
      ? [{ key: `meter_${incident.subject_device_id}`, label: "Meter", value: fmt.text(meterName(ownMeter)) }]
      : [];
  const summaryIncident = incident.detector === "meter-voltage" && incident.subject_device_id === null && incident.subject_edge_id === null;
  return {
    title: condition,
    entity: { kind: MONITORING_INCIDENT_ENTITY_KIND, id: incident.id, label: condition, href: incidentHref(microgridId, incident.id) },
    ...(state === "unchecked" ? { subtitle: "Ended when checking stopped, not because the site was seen to recover." } : {}),
    actions: [],
    links: monitoringLinks({ microgridId, incidents: true }),
    body: {
      sections: [
        { fields: [...summary, ...ownMeterFields] },
        ...(read.length ? [{ title: "What was read", fields: read }] : []),
        ...(summaryIncident
          ? [
              {
                title: "Meters",
                fields: meterFields.length
                  ? meterFields
                  : [{ key: "meters", label: "Meters", value: fmt.text("No meter's own incident overlaps this one any more.") }],
              },
            ]
          : []),
        { title: "Notices", fields: [...noticeFields(notices, fmt), ...told] },
        { title: "Look into it", fields: lookInto },
      ],
    },
  };
}
