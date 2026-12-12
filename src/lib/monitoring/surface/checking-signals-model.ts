/**
 * The signals of the `monitoring.checking` watcher (MON 6, #473; RFC #454
 * § 6): one for each microgrid of an organization with Monitoring on that
 * is not being checked, from stored rows only. A watcher that fails
 * silently is worse than none (§ 6), so this is how a person learns that
 * the incidents page may be missing something.
 *
 * A microgrid the scheduled check runs no detector on (every rule off, as
 * ../rules-on.ts decides it, the way the check itself does) gets no signal
 * at all: Monitoring is off for it, so its last check only gets older, and
 * that is not checking that stopped. Its rules page says Monitoring is off
 * for it (./rules-model.ts).
 *
 * Otherwise, why a microgrid is not being checked, in the order they are
 * judged (the first that holds is the one shown):
 *
 *   - `metering_off`: Metering is off for the organization, so the
 *     scheduled check does not take the microgrid (§ 4.9).
 *     Warn: someone turned it off.
 *   - `no_gateway`: the microgrid has no gateway (no edges row), the test
 *     fn_monitoring_due (MON 5) takes a microgrid by, so the scheduled check
 *     does not take it (§ 5.1; ./reads.ts). Your move: adding its gateways
 *     resolves it.
 *   - nothing to report: its last evaluation is under ten minutes old.
 *   - `failing`: an attempt is under ten minutes old but no evaluation is,
 *     so checks are being made and not completing: MGM could not read the
 *     site, its backend is not set up, or its evaluation is refused. That
 *     holds for a microgrid never evaluated too: MON 5 stamps its attempts
 *     row (fn_monitoring_mark_attempt), which fn_monitoring_health reads
 *     (20261212110000 header item 4). Critical.
 *   - `never`: no evaluation and no attempt are stored since Monitoring was
 *     last turned on (fn_monitoring_health sets older times aside). Warn:
 *     Monitoring was turned on, or the microgrid added, since the last
 *     check, or the scheduled check is not running yet. It stays a warning
 *     however long it lasts. A scheduled check that never runs is flagged
 *     on the workers view (monitoring-evaluate's failure flag, and a worker
 *     with no recorded run), not here; if that view stops flagging it,
 *     escalate `never` once Monitoring has been on for ten minutes.
 *   - `stale`: its last evaluation, or attempt, is ten minutes old or more.
 *     Critical: checking has stopped, and an outage now would go unseen.
 *
 * The times are fn_monitoring_health's (times only; the person's own
 * client). Ten minutes is five missed checks on the two-minute schedule
 * (RFC § 5.1) and MAX_GAP_MS in ../step.ts; if the schedule changes,
 * revisit both. Each signal leads to the microgrid's rules page, Monitoring's
 * own page about that microgrid, which says when it was last checked and
 * links to the metering backend's setup, where its gateways are added.
 *
 * Pure: no server-only import, no I/O; the clock is passed in.
 */
import { MAX_SIGNALS_PER_SOURCE, type Fmt, type SignalOut } from "@/lib/gui/surface";
import type { MonitoringHealthRow } from "@/lib/types/domain";
import { anyDetectorRuns, type RuleOnInput } from "../rules-on";
import type { Detector } from "../types";
import { zoneOf } from "./incidents-model";
import { rulesHref } from "./names";

/** A microgrid not evaluated for this long is not being checked (RFC § 6). */
export const NOT_CHECKED_AFTER_MS = 10 * 60_000;

export type CheckedMicrogrid = {
  id: string;
  name: string;
  timezone: string | null;
  /** When the microgrid was created: a time that does not move between polls, for a signal with no check time. */
  createdAt: string;
  /** Whether it has a gateway (an edges row), the test fn_monitoring_due takes it by (./reads.ts). */
  hasGateway: boolean;
};

/**
 * One row of fn_monitoring_health. Both times are NULL for a microgrid never
 * checked since Monitoring was last turned on (20261212110000), which the
 * generated row type does not say, so they are read as nullable here.
 */
export type HealthTimes = { [K in keyof MonitoringHealthRow]: K extends "microgrid_id" ? string : string | null };

export type CheckingReason = "metering_off" | "no_gateway" | "failing" | "never" | "stale";

/**
 * Why a microgrid is not being checked, or null when it is, or when the
 * scheduled check runs no detector on it (`anyRuleOn` false).
 */
export function checkingReason(
  microgrid: Pick<CheckedMicrogrid, "hasGateway"> & { anyRuleOn: boolean },
  health: Pick<HealthTimes, "last_evaluated_at" | "last_attempt_at"> | undefined,
  meteringOn: boolean,
  now: Date,
): CheckingReason | null {
  if (!microgrid.anyRuleOn) return null;
  if (!meteringOn) return "metering_off";
  if (!microgrid.hasGateway) return "no_gateway";
  const age = (at: string | null | undefined) => (at ? now.getTime() - Date.parse(at) : Number.POSITIVE_INFINITY);
  const evaluated = age(health?.last_evaluated_at);
  const attempted = age(health?.last_attempt_at);
  if (evaluated < NOT_CHECKED_AFTER_MS) return null;
  if (attempted < NOT_CHECKED_AFTER_MS) return "failing";
  if (!health?.last_evaluated_at && !health?.last_attempt_at) return "never";
  return "stale";
}

const SEVERITY: Readonly<Record<CheckingReason, "warn" | "critical">> = {
  metering_off: "warn",
  no_gateway: "warn",
  failing: "critical",
  never: "warn",
  stale: "critical",
};

const rank = (reason: CheckingReason) => (SEVERITY[reason] === "critical" ? 0 : 1);

export function buildCheckingSignals({
  microgrids,
  health,
  rules,
  detectors,
  meteringOn,
  now,
  fmt,
}: {
  /** The organization's microgrids. */
  microgrids: readonly CheckedMicrogrid[];
  /** fn_monitoring_health's rows for the organization. */
  health: readonly HealthTimes[];
  /** The organization's stored rules, each with its microgrid. */
  rules: readonly (RuleOnInput & { microgrid_id: string })[];
  /** The registered detectors, which decide with the rules whether the check runs any on a microgrid. */
  detectors: readonly Detector<unknown>[];
  /** Whether Metering is on for the organization. */
  meteringOn: boolean;
  now: Date;
  fmt: Fmt;
}): SignalOut[] {
  const byMicrogrid = new Map(health.map((row) => [row.microgrid_id, row]));
  const rulesOf = new Map<string, RuleOnInput[]>();
  for (const rule of rules) rulesOf.set(rule.microgrid_id, [...(rulesOf.get(rule.microgrid_id) ?? []), rule]);
  return microgrids
    .flatMap((m) => {
      const row = byMicrogrid.get(m.id);
      const anyRuleOn = anyDetectorRuns(rulesOf.get(m.id) ?? [], detectors);
      const reason = checkingReason({ hasGateway: m.hasGateway, anyRuleOn }, row, meteringOn, now);
      return reason ? [{ m, row, reason }] : [];
    })
    .sort((a, b) => rank(a.reason) - rank(b.reason) || a.m.name.localeCompare(b.m.name) || a.m.id.localeCompare(b.m.id))
    .slice(0, MAX_SIGNALS_PER_SOURCE)
    .map(({ m, row, reason }): SignalOut => {
      const zone = zoneOf(m.timezone);
      const last = row?.last_evaluated_at ?? row?.last_attempt_at ?? null;
      const iso = (t: string) => new Date(t).toISOString();
      const base = { id: m.id, severity: SEVERITY[reason], entity: { kind: "microgrid" as const, id: m.id, label: m.name }, href: rulesHref(m.id) };
      switch (reason) {
        case "metering_off":
          return { ...base, kind: "alarm", title: `${m.name}: not being checked, because Metering is off`, at: iso(m.createdAt) };
        case "no_gateway":
          return { ...base, kind: "your-move", title: `${m.name}: cannot be checked until it has a gateway`, at: iso(m.createdAt) };
        case "failing":
          return {
            ...base,
            kind: "alarm",
            title: `${m.name}: checks are not completing`,
            ...(row?.last_evaluated_at ? { facts: [fmt.datetime(row.last_evaluated_at, zone)] } : {}),
            at: iso(row?.last_evaluated_at ?? m.createdAt),
          };
        case "never":
          return { ...base, kind: "alarm", title: `${m.name}: not checked yet`, at: iso(m.createdAt) };
        case "stale":
          return {
            ...base,
            kind: "alarm",
            // Fixed, so the title does not change between polls; the fact gives the time.
            title: `${m.name}: not checked for over ten minutes`,
            facts: [fmt.datetime(last as string, zone)],
            at: iso(last as string),
          };
      }
    });
}
