/**
 * rules-model.ts — what Monitoring checks on one microgrid, as a `record`
 * view model (`monitoring.rules`, MON 6, #473; RFC #454 § 4.4, § 4.9,
 * § 7.1).
 *
 * Pure: no server-only import, no clock, no I/O. A section per detector a
 * rule may be set for (SET_RULE_DETECTORS in ../schemas.ts): whether it is
 * checked, its settings and when they were last changed, from its stored
 * rule or, where none is stored, its defaults, which the scheduled check
 * uses for a microgrid with no rule (20261209110000 header item 7). A
 * detector with no defaults (the battery detectors) and no rule is shown
 * off, "no levels entered" (RFC § 4.4: nothing runs until someone saves),
 * and its form starts with no levels, never suggested ones. The view offers
 * `monitoring.set-rule` once per detector, its form starting at what that
 * section shows.
 *
 * While the battery charge rule is on with its reserve less than
 * RESERVE_CUTOFF_CAUTION_PCT points above the inverter's cut-off, the
 * warning notice says the site may shut down before the critical incident
 * is confirmed, which takes the rule's confirmations of checks; a warning,
 * never a refusal (checkParams refuses only a reserve at or under the
 * cut-off).
 *
 * While the grid outage rule is on (as the page shows it: stored on, or on
 * its defaults) and its restore level is above RESTORE_V_WARN_ABOVE, the
 * page's warning notice says a site's supply may never reach that level, so
 * an outage would not end on its own (#482's review note 5). MGM stores no
 * supply voltage, so the level is fixed. It is a warning, never a refusal,
 * and it is shown from the rule the page shows: the kit's form draws a
 * field's static description only (fieldsOf in
 * src/lib/gui/kit/action-form.tsx), with nothing that changes with what is
 * typed, so the form's field carries a fixed caution
 * (SetRuleBody.restore_v in ../schemas.ts) and the notice appears once such
 * a rule is saved. A rule turned off ends no outage and opens none, so it
 * gets no warning.
 *
 * While the scheduled check would run no detector on the microgrid (every
 * rule off, as ../rules-on.ts decides it), the notice says Monitoring is off
 * for it, and the monitoring.checking watcher reports nothing for it
 * (./checking-signals-model.ts). The notice says no condition is judged:
 * MON 5's job takes such a microgrid (fn_monitoring_due filters on gateways
 * and plugins, not rules) but does not read its site; it applies it with no
 * evaluation (../run.ts), by the same decision.
 *
 * A last section says when the microgrid was last checked, whether it has a
 * gateway in MGM, and who is told: while Notifying is on, a reference to the
 * person's own subscriptions, where they choose to be told; while it is off,
 * that incidents show only in MGM (RFC § 4.9, § 7.1), which the page's
 * notice says too. A microgrid with no gateway is one the scheduled check
 * never takes (fn_monitoring_due, MON 5), and the notice says Monitoring has
 * nothing to check there. Other plugins' pages are references with an href,
 * as on the incident page: a LinkRef goes only to Monitoring's own pages
 * (gui-surface.test.ts check 7).
 */
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import type { MonitoringRule } from "@/lib/types/domain";
import { anyDetectorRuns } from "../rules-on";
import { bodyFieldsOf, RESTORE_V_WARN_ABOVE, SET_RULE_DETECTORS, type SetRuleDetector, type SetRuleInput } from "../schemas";
import type { Detector } from "../types";
import { detectorTitle } from "./copy";
import { monitoringLinks, zoneOf } from "./incidents-model";
import { SET_RULE_ACTION, backendHref, subscriptionsHref } from "./names";

/** Each detector's fields are keyed by its name with underscores, so a section's keys are its own. */
const keyOf = (detector: SetRuleDetector, field: "checked" | "settings" | "changed") =>
  `${detector.replaceAll("-", "_")}_${field}`;

/** Every field key the view emits. */
export const RULES_KEYS = [
  ...SET_RULE_DETECTORS.flatMap((d) => [keyOf(d, "checked"), keyOf(d, "settings"), keyOf(d, "changed")]),
  "last_checked",
  "gateways",
  "told",
] as const;

/** The notice for a grid outage rule that is on with its restore level above RESTORE_V_WARN_ABOVE. */
export const restoreVWarning = (restoreV: number) =>
  `The grid outage rule counts the grid as back only at ${restoreV} V or above. If the site's supply never reaches that, an outage won't end on its own.`;

/**
 * A battery charge reserve fewer points than this above the cut-off gets a
 * caution: the critical incident is confirmed only after the rule's
 * confirmations of checks (two minutes apart), and the gateway goes silent
 * when the inverter cuts the site off, so a reserve close to the cut-off
 * may never be confirmed. Ten points is a round margin chosen for MON 7
 * (#474), not a measured drain; if a site's charge falls faster, raise it.
 */
export const RESERVE_CUTOFF_CAUTION_PCT = 10;

/** The notice for a battery charge rule that is on with its reserve close to the cut-off. */
export const reserveCloseWarning = (reservePct: number, cutoffPct: number) =>
  `The battery charge rule's reserve (${reservePct}%) is less than ${RESERVE_CUTOFF_CAUTION_PCT} points above the inverter's cut-off (${cutoffPct}%). The critical incident is confirmed only after several checks in a row, so the site may shut down before it is.`;

export const RULES_TITLE = "Monitoring rules";

export const NOTIFYING_OFF_TEXT = "Notifying is off for this organization, so incidents show only in MGM and nobody is told by email.";
export const NOTIFYING_OFF_NOTICE = `${NOTIFYING_OFF_TEXT} An organization manager turns it on in Settings → Plugins.`;
export const NO_GATEWAY_NOTICE =
  "This microgrid has no gateway in MGM, so Monitoring has nothing to check. Set up its metering backend and add its gateways first.";
export const ALL_RULES_OFF_NOTICE =
  "Monitoring is off for this microgrid: every condition is turned off, so no condition is judged and no incident opens. Turn a condition on to check it again.";

type Field = LoadedModel<"record">["body"]["sections"][number]["fields"][number];

/** What a detector with no defaults and no rule shows as its settings. */
export const UNSET_SETTINGS_TEXT = "No levels entered: not checked until this site's levels are saved";

/** A rule's settings in a sentence: its levels, how many checks confirm a change, and the quiet period. */
export function settingsText(detector: string, params: Readonly<Record<string, unknown>>): string {
  const f = bodyFieldsOf(params);
  const parts: string[] = [];
  if (detector === "grid-outage" && f.floor_v !== undefined && f.restore_v !== undefined) {
    parts.push(`Outage below ${f.floor_v} V, back at ${f.restore_v} V`);
  }
  if (detector === "battery-charge" && f.reserve_pct !== undefined && f.cutoff_pct !== undefined && f.margin_pct !== undefined) {
    const levels = (f.warn_levels ?? []).map((row) => row.level_pct);
    if (levels.length) parts.push(`Warn at ${levels.map((level) => `${level}%`).join(", ")}`);
    parts.push(`${levels.length ? "critical" : "Critical"} at the ${f.reserve_pct}% reserve`);
    parts.push(`inverter cut-off ${f.cutoff_pct}%`);
    parts.push(`ends above ${(levels[0] ?? f.reserve_pct) + f.margin_pct}%`);
  }
  if (f.confirmations !== undefined) parts.push(`${f.confirmations} checks in a row`);
  if (f.quiet_minutes !== undefined) parts.push(`${f.quiet_minutes} min quiet after an incident`);
  return parts.join("; ");
}

/** A battery charge rule's reserve and cut-off when they are fewer than RESERVE_CUTOFF_CAUTION_PCT points apart, else null. */
export function reserveTooClose(detector: string, params: Readonly<Record<string, unknown>>): { reservePct: number; cutoffPct: number } | null {
  const f = bodyFieldsOf(params);
  if (detector !== "battery-charge" || f.reserve_pct === undefined || f.cutoff_pct === undefined) return null;
  return f.reserve_pct - f.cutoff_pct < RESERVE_CUTOFF_CAUTION_PCT ? { reservePct: f.reserve_pct, cutoffPct: f.cutoff_pct } : null;
}

/** A grid outage rule's restore level when it is above RESTORE_V_WARN_ABOVE, else null. */
export function restoreTooHigh(detector: string, params: Readonly<Record<string, unknown>>): number | null {
  const restore = bodyFieldsOf(params).restore_v;
  return detector === "grid-outage" && restore !== undefined && restore > RESTORE_V_WARN_ABOVE ? restore : null;
}

export function buildRulesModel({
  organizationId,
  microgridId,
  timezone,
  rules,
  detectors,
  notifyingOn,
  hasGateway,
  lastCheckedAt,
  fmt,
}: {
  organizationId: string;
  microgridId: string;
  timezone: string | null;
  /** The microgrid's stored rules. */
  rules: readonly MonitoringRule[];
  /** The registered detectors: their defaults, and whether the scheduled check runs any of them here. */
  detectors: readonly Detector<unknown>[];
  notifyingOn: boolean;
  /** Whether the microgrid has a gateway (an edges row), the test fn_monitoring_due takes it by (./reads.ts). */
  hasGateway: boolean;
  /** The microgrid's last evaluation (fn_monitoring_health), or null when it has none. */
  lastCheckedAt: string | null;
  fmt: Fmt;
}): LoadedModel<"record"> {
  const zone = zoneOf(timezone);
  const stored = new Map(rules.map((rule) => [rule.detector, rule]));
  const defaultsOf = (detector: string) =>
    (detectors.find((d) => d.name === detector)?.defaults as Readonly<Record<string, number>> | null | undefined) ?? null;
  const params = { id: microgridId };

  const perDetector = SET_RULE_DETECTORS.map((detector) => {
    const rule = stored.get(detector);
    const defaults = defaultsOf(detector);
    const values = (rule?.params as Record<string, unknown> | undefined) ?? defaults ?? {};
    // A detector with no rule runs on its defaults, and one with none stays
    // off (20261209110000 header item 7); its form then starts on, with no
    // levels, so saving it is what turns it on.
    const enabled = rule ? rule.enabled : defaults !== null;
    const prefill: Partial<SetRuleInput> = { detector, enabled: rule ? rule.enabled : true, ...bodyFieldsOf(values) };
    const title = detectorTitle(detector);
    const tooHigh = enabled ? restoreTooHigh(detector, values) : null;
    const tooClose = enabled ? reserveTooClose(detector, values) : null;
    const status = rule ? (rule.enabled ? "on" : "off") : defaults !== null ? "default" : "unset";
    const fields: Field[] = [
      { key: keyOf(detector, "checked"), label: "Checked", value: fmt.status("monitoringRule", status) },
      {
        key: keyOf(detector, "settings"),
        label: "Settings",
        value: fmt.text(status === "unset" ? UNSET_SETTINGS_TEXT : settingsText(detector, values)),
      },
      {
        key: keyOf(detector, "changed"),
        label: "Last changed",
        value: rule ? fmt.datetime(rule.updated_at, zone) : fmt.text(status === "unset" ? "Never" : "Never: the defaults"),
      },
    ];
    return {
      section: { title, fields },
      action: { action: SET_RULE_ACTION.id, params, prefill, label: `Change: ${title}` },
      warnings: [
        ...(tooHigh === null ? [] : [restoreVWarning(tooHigh)]),
        ...(tooClose === null ? [] : [reserveCloseWarning(tooClose.reservePct, tooClose.cutoffPct)]),
      ],
    };
  });

  const checking: Field[] = [
    { key: "last_checked", label: "Last checked", value: lastCheckedAt ? fmt.datetime(lastCheckedAt, zone) : fmt.text("Not checked yet") },
    {
      key: "gateways",
      label: "Gateways",
      value: fmt.ref({
        kind: "microgrid",
        id: microgridId,
        label: hasGateway ? "Added" : "None: Monitoring has nothing to check on this microgrid",
        href: backendHref(microgridId),
      }),
    },
    {
      key: "told",
      label: "Who is told",
      value: notifyingOn
        ? fmt.ref({ kind: "organization", id: organizationId, label: "Staff who subscribe: choose what you are told", href: subscriptionsHref(organizationId) })
        : fmt.text(NOTIFYING_OFF_TEXT),
    },
  ];

  const notices = [
    ...(anyDetectorRuns(rules, detectors) ? [] : [ALL_RULES_OFF_NOTICE]),
    ...perDetector.flatMap((d) => d.warnings),
    ...(hasGateway ? [] : [NO_GATEWAY_NOTICE]),
    ...(notifyingOn ? [] : [NOTIFYING_OFF_NOTICE]),
  ];
  return {
    title: RULES_TITLE,
    subtitle:
      "What Monitoring checks on this microgrid. An incident opens after several checks in a row find the condition, and ends after as many find it gone. A rule nobody has changed uses defaults that suit any site. The battery rules have no defaults: they stay off until this site's levels are entered.",
    actions: perDetector.map((d) => d.action),
    links: monitoringLinks({ microgridId, incidents: true, rules: false }),
    ...(notices.length ? { notice: { tone: "warning" as const, text: notices.join("\n") } } : {}),
    body: { sections: [...perDetector.map((d) => d.section), { title: "Checking", fields: checking }] },
  };
}
