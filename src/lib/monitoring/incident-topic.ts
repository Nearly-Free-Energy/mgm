/**
 * The `monitoring.incident` notice topic (RFC #454 § 4.6, § 5.3; ADR-011
 * decision 2): what Monitoring hands to Notifying's outbox when an incident
 * opens, escalates or resolves, and the fixed copy Notifying sends for it.
 *
 * Registered in the root's `noticeTopics` by Monitoring's platform plugin
 * (./platform-plugin.ts). The topic CHECKs on notifying_subscriptions and
 * notifying_notices list `monitoring.incident` from migration 20261209140000
 * on, and src/lib/notifying/__tests__/registries.test.ts fails while the two
 * differ. This is the one Notifying module Monitoring imports (RFC § 3.3).
 *
 * - Facts are numbers and codes: the microgrid and incident (for the link),
 *   the detector and the kind of subject, the times, and the incident's own
 *   numbers (a voltage, a level, a count, a duration). Closed: a key the
 *   shape does not name fails the parse, and the job's route parses every
 *   notice before fn_monitoring_apply, so a malformed one fails its
 *   microgrid there and never reaches the outbox. Notifying parses again at
 *   send time and settles one that does not parse as `notice_invalid`.
 * - Labels are the microgrid's name and time zone, which fn_monitoring_apply
 *   reads in the hand-over's own transaction and compares with what the
 *   route parsed.
 * - The copy names the microgrid, the condition, its level and threshold,
 *   the times in the microgrid's zone and the incident's page; never a
 *   vendor's text, a tenant's or a meter's name, or a sign-in link (the
 *   notices rule in src/lib/email/notices.ts). A gateway is not named either:
 *   labels hold the microgrid's name only.
 * - Severity follows the one ladder signals and mail share: a `resolved`
 *   notice carries the incident's highest severity (a transition's severity
 *   for `resolved` is the last it had, and severity only rises), so whoever
 *   was told of the opening is told of the end.
 *
 * The detectors listed are the ones the database accepts (the detector
 * CHECKs, newest in 20261213100000), each added here in the same commit as
 * there: the job's route parses every notice before fn_monitoring_apply
 * (run.ts), so a detector the database takes and this shape refuses would
 * fail its microgrid on every check.
 *
 * An escalation is handed over only when it raises the incident's severity
 * (fn_monitoring_apply, 20261213100000 header item 4), so a battery charge
 * escalation that reaches this copy is the one to the reserve, a battery
 * voltage one the one below the critical level, and a meter voltage one the
 * summary's first critical meter.
 *
 * Meter voltage (MON 7, #474; decision 10): only its summary incident, about
 * the site, hands a notice over, and its facts hold a count of meters and,
 * when one of those meters read below the level on that check, the lowest
 * voltage read below it among them,
 * never a meter's id or name; a meter's own incident hands none
 * over (fn_monitoring_apply refuses one that carries notice facts,
 * 20261213110000). The copy says how many meters are low and that the
 * incident's page lists them; that page names them to staff only. The
 * count is of the meters at the level named (at critical, the meters below
 * the critical level). Its resolution says how many low meters stopped
 * reporting rather than recovered (`metersSilent`), and claims the restore
 * level only when none did. On a microgrid with one meter the count and the
 * lowest voltage still point at one tenant for anyone who knows the site
 * (ADR-011's amendment for MON 7 accepts it).
 */
import { z } from "zod";
import { MONITORING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import type { NoticeTopic, RenderedNotice } from "@/lib/notifying/topics";
import { SITE_NOW_METERS_MAX } from "@/lib/metering/types";

export const MONITORING_INCIDENT_TOPIC = "monitoring.incident";

/** The events a notice of this topic carries: an incident's transitions (step.ts). */
export const INCIDENT_EVENTS = ["opened", "escalated", "resolved"] as const;

/** An instant, as epoch milliseconds. */
const instant = z.number().int().min(0).max(8_640_000_000_000_000);

export const IncidentNoticeFacts = z.strictObject({
  microgridId: z.guid(),
  incidentId: z.guid(),
  detector: z.enum(["gateway-offline", "grid-outage", "battery-charge", "battery-voltage", "meter-voltage"]),
  subject: z.enum(["site", "gateway"]),
  /** When the condition began: the first reading of the run that confirmed the incident. */
  startedAt: instant,
  /** When this transition was confirmed. */
  at: instant,
  /** The readings in a row that confirmed it (at most the rule's confirmations). */
  readings: z.number().int().min(1).max(10),
  /**
   * The highest readable grid phase, in V (grid-outage); the lowest voltage
   * read at a low meter, in V (meter-voltage: on the summary's opening and
   * escalation, the lowest read below the level among the meters counted,
   * absent when none of them read below it on that check).
   */
  voltageV: z.number().min(0).max(500).optional(),
  /** The rule's floor, in V (grid-outage, opened and escalated). */
  floorV: z.number().min(1).max(400).optional(),
  /** The rule's restore level, in V (grid-outage and meter-voltage, resolved). */
  restoreV: z.number().min(1).max(400).optional(),
  /** The battery's charge read, % (battery-charge). */
  socPct: z.number().min(0).max(100).optional(),
  /** The level crossed, % (battery-charge, opened and escalated): a warn level or the reserve. */
  levelPct: z.number().int().min(1).max(99).optional(),
  /** The charge above which it ends, % (battery-charge, resolved). */
  restorePct: z.number().int().min(2).max(99).optional(),
  /** The pack voltage read, in V (battery-voltage). */
  packV: z.number().min(1).max(1500).optional(),
  /** The level crossed, in V (battery-voltage and meter-voltage, opened and escalated): the rule's warn or critical level. */
  levelV: z.number().min(2).max(1000).optional(),
  /**
   * How many meters (meter-voltage): low (opened, escalated), or read on the
   * reading that resolved it (resolved); 1 to SITE_NOW_METERS_MAX. A count,
   * never which.
   */
  meters: z.number().int().min(1).max(SITE_NOW_METERS_MAX).optional(),
  /**
   * How many meters that were low stopped reporting before they recovered
   * (meter-voltage, resolved): open meters the summary no longer counts,
   * whose own incidents stay open; 0 to SITE_NOW_METERS_MAX. A count, never
   * which.
   */
  metersSilent: z.number().int().min(0).max(SITE_NOW_METERS_MAX).optional(),
  /** From when the condition began to when its recovery began (resolved). */
  durationMs: z.number().int().min(0).max(1_000_000_000_000).optional(),
});
export type IncidentNoticeFacts = z.infer<typeof IncidentNoticeFacts>;

export const IncidentNoticeLabels = z.strictObject({
  microgridName: z.string().trim().min(1).max(200),
  timeZone: z.string().min(1).max(64),
});
export type IncidentNoticeLabels = z.infer<typeof IncidentNoticeLabels>;

/** The incident's page (MON 6, #473). */
export const incidentPath = (microgridId: string, incidentId: string): `/${string}` =>
  `/microgrids/${microgridId}/incidents/${incidentId}`;

/** An instant in the microgrid's zone, as "9 Dec 2026, 14:05 (Africa/Kampala)"; UTC when the zone is unknown. */
export function formatInstant(ms: number, timeZone: string): string {
  const options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  try {
    return `${new Intl.DateTimeFormat("en-GB", { ...options, timeZone }).format(ms)} (${timeZone})`;
  } catch {
    return `${new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(ms)} (UTC)`;
  }
}

/** A duration in words: "less than a minute", "about 5 minutes", "about 2 hours 10 minutes", "about 3 days 4 hours". */
export function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (minutes < 60) return `about ${unit(minutes, "minute")}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return `about ${unit(hours, "hour")}${rest ? ` ${unit(rest, "minute")}` : ""}`;
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `about ${unit(days, "day")}${rest ? ` ${unit(rest, "hour")}` : ""}`;
}

const volts = (value: number | undefined) => (value === undefined ? "an unknown voltage" : `${Math.round(value)} V`);
/** A pack voltage to a tenth of a volt, as a pack's levels are set ("47.6 V"). */
const volts1 = (value: number | undefined) => (value === undefined ? "an unknown voltage" : `${Number(value.toFixed(1))} V`);
const pct = (value: number | undefined) => (value === undefined ? "an unknown level" : `${Math.round(value)}%`);
const meterCount = (n: number | undefined) => (n === undefined ? "Some meters" : n === 1 ? "1 meter" : `${n} meters`);

/** What the condition is, by detector and subject, for each kind of notice. */
function copy(facts: IncidentNoticeFacts, labels: IncidentNoticeLabels): {
  opened: [string, string];
  resolved: [string, string];
  condition: string;
  /** The escalation's own copy, where the detector has one; else a general "is worse". */
  escalated?: [string, string];
} {
  const name = labels.microgridName.trim();
  const since = formatInstant(facts.startedAt, labels.timeZone);
  const lasted = facts.durationMs === undefined ? "" : ` It lasted ${formatDuration(facts.durationMs)}, from ${since}.`;
  if (facts.detector === "grid-outage") {
    return {
      condition: "the grid outage",
      opened: [
        `${name}: the grid is down`,
        `Every grid phase MGM can read at ${name} has been below ${volts(facts.floorV)} on ${facts.readings} readings in a row, since ${since}. The highest phase read was ${volts(facts.voltageV)}. The site is running without the grid.`,
      ],
      resolved: [
        `${name}: the grid is back`,
        `A grid phase at ${name} is back at ${volts(facts.voltageV)}, at or above ${volts(facts.restoreV)}, on ${facts.readings} readings in a row.${lasted}`,
      ],
    };
  }
  if (facts.detector === "battery-charge") {
    return {
      condition: "the low battery charge",
      opened: [
        `${name}: the battery charge is low`,
        `The battery at ${name} has been at or under ${pct(facts.levelPct)} charge on ${facts.readings} readings in a row, since ${since}. The last charge read was ${pct(facts.socPct)}.`,
      ],
      escalated: [
        `${name}: the battery is at its reserve`,
        `The battery at ${name} has been at or under its reserve of ${pct(facts.levelPct)} on ${facts.readings} readings in a row. The last charge read was ${pct(facts.socPct)}. The low charge began ${since}.`,
      ],
      resolved: [
        `${name}: the battery has charged again`,
        `The battery at ${name} is back above ${pct(facts.restorePct)}, at ${pct(facts.socPct)}, on ${facts.readings} readings in a row.${lasted}`,
      ],
    };
  }
  if (facts.detector === "battery-voltage") {
    return {
      condition: "the low battery voltage",
      opened: [
        `${name}: the battery voltage is low`,
        `The battery pack at ${name} has been below ${volts1(facts.levelV)} while not charging on ${facts.readings} readings in a row, since ${since}. The last pack voltage read was ${volts1(facts.packV)}.`,
      ],
      escalated: [
        `${name}: the battery voltage is critical`,
        `The battery pack at ${name} has been below its critical level of ${volts1(facts.levelV)} while not charging on ${facts.readings} readings in a row. The last pack voltage read was ${volts1(facts.packV)}. The low voltage began ${since}.`,
      ],
      resolved: [
        `${name}: the battery is charging again`,
        `The battery at ${name} has been charging on ${facts.readings} readings in a row, at ${volts1(facts.packV)}.${lasted}`,
      ],
    };
  }
  if (facts.detector === "meter-voltage") {
    const count = meterCount(facts.meters);
    const are = facts.meters === 1 ? "is" : "are";
    const have = facts.meters === 1 ? "has" : "have";
    const silent = facts.metersSilent ?? 0;
    const silentCount = meterCount(silent);
    const [silentWas, silentIt, silentIts, silentThem] = silent === 1 ? ["was", "it", "its", "it"] : ["were", "they", "their", "them"];
    // Absent when none of the meters counted read below the level on the
    // check that opened or escalated the summary (meter-voltage.ts): then no
    // voltage is named.
    const lowest = facts.voltageV === undefined ? "" : ` The lowest voltage read was ${volts(facts.voltageV)}.`;
    return {
      condition: "the low meter voltage",
      opened: [
        `${name}: low voltage at ${count.toLowerCase()}`,
        `${count} at ${name} ${have} read below ${volts(facts.levelV)} on ${facts.readings} readings in a row, since ${since}.${lowest} The incident's page lists the meters.`,
      ],
      escalated: [
        `${name}: meter voltage is critical`,
        `${count} at ${name} ${are} below the critical level of ${volts(facts.levelV)}, on ${facts.readings} readings in a row.${lowest} The low voltage began ${since}. The incident's page lists the meters.`,
      ],
      // The summary also resolves when its last low meters stop reporting
      // (meter-voltage.ts): then it says so, and does not say they are back.
      resolved: silent
        ? [
            `${name}: no meter that reports is low`,
            `No meter at ${name} that MGM can still read is low (${count.toLowerCase()} read). ${silentCount} that ${silentWas} low stopped reporting before ${silentIt} recovered; ${silentIts} own incident${silent === 1 ? " stays" : "s stay"} open, and the incident's page lists ${silentThem}.${lasted}`,
          ]
        : [
            `${name}: meter voltages are back`,
            `Every meter at ${name} that was low has read at or above ${volts(facts.restoreV)} on ${facts.readings} readings in a row (${count.toLowerCase()} read).${lasted}`,
          ],
    };
  }
  if (facts.subject === "gateway") {
    return {
      condition: "the offline gateway",
      opened: [
        `${name}: a gateway is offline`,
        `A gateway at ${name} has been reported offline on ${facts.readings} checks in a row, since ${since}. Its meters do not report while it is offline.`,
      ],
      resolved: [
        `${name}: the gateway is back online`,
        `The gateway at ${name} that was offline has been reported online on ${facts.readings} checks in a row.${lasted}`,
      ],
    };
  }
  return {
    condition: "the unreadable metering backend",
    opened: [
      `${name}: MGM cannot read the metering backend`,
      `MGM has not been able to read the metering backend for ${name} on ${facts.readings} checks in a row, since ${since}. Until it answers, MGM cannot tell whether the site's gateways and grid are up.`,
    ],
    resolved: [
      `${name}: the metering backend is answering again`,
      `MGM has read the metering backend for ${name} on ${facts.readings} checks in a row.${lasted}`,
    ],
  };
}

const SEVERITY_WORD = { info: "Notice", warn: "Warning", critical: "Critical" } as const;

export function renderIncidentNotice(input: {
  event: string;
  severity: "info" | "warn" | "critical";
  facts: IncidentNoticeFacts;
  labels: IncidentNoticeLabels;
}): RenderedNotice {
  const { facts, labels } = input;
  const text = copy(facts, labels);
  const linkPath = incidentPath(facts.microgridId, facts.incidentId);
  const at = formatInstant(facts.at, labels.timeZone);
  if (input.event === "resolved") {
    const [subject, body] = text.resolved;
    return { subject: `Resolved: ${subject}`, body: `${body}\n\nConfirmed at ${at}.`, linkPath };
  }
  if (input.event === "escalated" && text.escalated) {
    const [subject, body] = text.escalated;
    return { subject: `${SEVERITY_WORD[input.severity]}: ${subject}`, body: `${body}\n\nConfirmed at ${at}.`, linkPath };
  }
  if (input.event === "escalated") {
    const name = labels.microgridName.trim();
    return {
      subject: `${SEVERITY_WORD[input.severity]}: ${name}: ${text.condition} is worse`,
      body: `${text.condition[0].toUpperCase()}${text.condition.slice(1)} at ${name} has got worse, on ${facts.readings} readings in a row. It began ${formatInstant(facts.startedAt, labels.timeZone)}.\n\nConfirmed at ${at}.`,
      linkPath,
    };
  }
  const [subject, body] = text.opened;
  return { subject: `${SEVERITY_WORD[input.severity]}: ${subject}`, body: `${body}\n\nConfirmed at ${at}.`, linkPath };
}

/** The topic, as Monitoring's platform plugin registers it. */
export const monitoringIncidentTopic: NoticeTopic<IncidentNoticeFacts, IncidentNoticeLabels> = {
  id: MONITORING_INCIDENT_TOPIC,
  title: "Site incidents",
  plugin: MONITORING_PLUGIN_NAME,
  audience: "staff",
  events: INCIDENT_EVENTS,
  facts: IncidentNoticeFacts,
  labels: IncidentNoticeLabels,
  render: (input) => renderIncidentNotice(input),
};
