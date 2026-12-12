/**
 * rules-model.ts — what Monitoring checks on one microgrid, as a `record`
 * view model (`monitoring.rules`, MON 6, #473; RFC #454 § 4.4, § 4.9,
 * § 7.1).
 *
 * Pure: no server-only import, no clock, no I/O. A section per detector a
 * rule may be set for (SET_RULE_DETECTORS in ../schemas.ts, the two whose
 * rules suit any site; the battery and meter detectors are MON 7's): whether
 * it is checked, its settings and when they were last changed, from its
 * stored rule or, where none is stored, its defaults, which the scheduled
 * check uses for a microgrid with no rule (20261209110000 header item 7).
 * The view offers `monitoring.set-rule` once per detector, its form
 * starting at what that section shows.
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
 * (./checking-signals-model.ts). The notice says no condition is judged,
 * not that the site is not read: MON 5's job still takes such a microgrid
 * (fn_monitoring_due filters on gateways and plugins, not rules) and reads
 * its site before it plans (evaluateOrganization in ../run.ts), so a failed
 * read there still counts as a failed microgrid in the run. If the job
 * comes to skip it before the read, the notice still holds.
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

export const RULES_TITLE = "Monitoring rules";

export const NOTIFYING_OFF_TEXT = "Notifying is off for this organization, so incidents show only in MGM and nobody is told by email.";
export const NOTIFYING_OFF_NOTICE = `${NOTIFYING_OFF_TEXT} An organization manager turns it on in Settings → Plugins.`;
export const NO_GATEWAY_NOTICE =
  "This microgrid has no gateway in MGM, so Monitoring has nothing to check. Set up its metering backend and add its gateways first.";
export const ALL_RULES_OFF_NOTICE =
  "Monitoring is off for this microgrid: every condition is turned off, so no condition is judged and no incident opens. Turn a condition on to check it again.";

type Field = LoadedModel<"record">["body"]["sections"][number]["fields"][number];

/** A rule's settings in a sentence: its levels, how many checks confirm a change, and the quiet period. */
export function settingsText(detector: string, params: Readonly<Record<string, unknown>>): string {
  const f = bodyFieldsOf(params);
  const parts: string[] = [];
  if (detector === "grid-outage" && f.floor_v !== undefined && f.restore_v !== undefined) {
    parts.push(`Outage below ${f.floor_v} V, back at ${f.restore_v} V`);
  }
  if (f.confirmations !== undefined) parts.push(`${f.confirmations} checks in a row`);
  if (f.quiet_minutes !== undefined) parts.push(`${f.quiet_minutes} min quiet after an incident`);
  return parts.join("; ");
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
    const values = (rule?.params as Record<string, unknown> | undefined) ?? defaultsOf(detector) ?? {};
    const enabled = rule ? rule.enabled : true;
    const prefill: Partial<SetRuleInput> = { detector, enabled, ...bodyFieldsOf(values) };
    const title = detectorTitle(detector);
    const tooHigh = enabled ? restoreTooHigh(detector, values) : null;
    const fields: Field[] = [
      { key: keyOf(detector, "checked"), label: "Checked", value: fmt.status("monitoringRule", rule ? (rule.enabled ? "on" : "off") : "default") },
      { key: keyOf(detector, "settings"), label: "Settings", value: fmt.text(settingsText(detector, values)) },
      { key: keyOf(detector, "changed"), label: "Last changed", value: rule ? fmt.datetime(rule.updated_at, zone) : fmt.text("Never: the defaults") },
    ];
    return {
      section: { title, fields },
      action: { action: SET_RULE_ACTION.id, params, prefill, label: `Change: ${title}` },
      warning: tooHigh === null ? null : restoreVWarning(tooHigh),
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
    ...perDetector.flatMap((d) => (d.warning ? [d.warning] : [])),
    ...(hasGateway ? [] : [NO_GATEWAY_NOTICE]),
    ...(notifyingOn ? [] : [NOTIFYING_OFF_NOTICE]),
  ];
  return {
    title: RULES_TITLE,
    subtitle:
      "What Monitoring checks on this microgrid. An incident opens after several checks in a row find the condition, and ends after as many find it gone. A rule nobody has changed uses defaults that suit any site.",
    actions: perDetector.map((d) => d.action),
    links: monitoringLinks({ microgridId, incidents: true, rules: false }),
    ...(notices.length ? { notice: { tone: "warning" as const, text: notices.join(" ") } } : {}),
    body: { sections: [...perDetector.map((d) => d.section), { title: "Checking", fields: checking }] },
  };
}
