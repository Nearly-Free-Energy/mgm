/**
 * The rules every detector keeps (RFC #454 § 4.2), in one place: a detector
 * says what one reading shows, and `step` decides what that changes.
 *
 * - Confirmation: one reading never opens, escalates or resolves anything;
 *   it takes `confirmations` readings in a row.
 * - No data is not a reading: a reading with no usable value advances no
 *   count in either direction and breaks no run. Only a gap of more than
 *   MAX_GAP_MS since the last usable reading resets a partial run, so a
 *   source that drops one read in a few still confirms within the gap.
 * - Time: a reading at or a little before the last one is a repeat and
 *   changes nothing; one more than MAX_GAP_MS before it means the clock was
 *   reset (or a time was wrong), and starts the counting again.
 * - One incident per condition: an open incident is escalated or resolved,
 *   never opened again, and after it resolves the condition may open again
 *   only once the quiet period has passed.
 */
import type { MonitoringReading, DetectorResult, DetectorState, Facts, Severity, TransitionKind } from "./types";

/** Severities in the order they rise; an incident's severity never falls. */
const SEVERITY_RANK: Record<Severity, number> = { warn: 0, critical: 1 };

/**
 * Readings further apart than this never combine into one run. Ten minutes
 * is five missed checks on the two-minute schedule RFC #454 § 5 proposes,
 * and the age at which `monitoring.checking` calls a microgrid unchecked
 * (§ 6). If the schedule becomes slower than about five minutes, raise it.
 */
export const MAX_GAP_MS = 10 * 60_000;

/**
 * A value older than this, against the time its source finished the read,
 * is stale and counts as no data. The OpenEMS provider stamps a value with
 * the time its answer arrived, so this bites only for a source that gives
 * older values.
 */
export const STALE_MS = 5 * 60_000;

/**
 * How far after the source's read time a value may be stamped and still be
 * used: a source whose clock runs a little ahead of the one that stamped
 * the read. `SiteNow` promises no value after `readAt`; this is tolerance,
 * not a second rule.
 */
export const MAX_SKEW_MS = 60_000;

/**
 * Whether a value given at `at` may be used in `reading`. It is judged
 * against the source's own read time (`site.readAt`), the clock that
 * stamped the values, and never against `reading.at`, the check's time,
 * which a caller may take before the read finishes.
 */
export function isFresh(at: number, reading: MonitoringReading): boolean {
  const readAt = reading.site?.readAt ?? reading.at;
  return at - readAt <= MAX_SKEW_MS && readAt - at <= STALE_MS;
}

/**
 * What one reading shows about one condition, or null when it holds no
 * usable value (missing, stale or implausible). `depth` 0 is the condition
 * absent; 1 and up how deep it is. `recovered` is the resolve condition,
 * which may be stricter than depth 0 (a margin, a restore level, charging).
 */
export type Observation = { depth: number; recovered: boolean } | null;

export type StepRules = {
  confirmations: number;
  quietMs: number;
  severityOf(depth: number): Severity;
  /**
   * The facts a transition carries, from the reading being stepped. Called
   * only for a reading that held a usable value.
   */
  facts(kind: TransitionKind, depth: number): Facts;
};

export const EMPTY_STATE: DetectorState = {
  open: null,
  run: null,
  lastAt: null,
  lastUsableAt: null,
  resolvedAt: null,
};

export function step(
  stored: DetectorState | null,
  at: number,
  observation: Observation,
  rules: StepRules
): DetectorResult {
  let previous = stored ?? EMPTY_STATE;
  if (previous.lastAt !== null && at <= previous.lastAt) {
    // A repeated or slightly out-of-order reading changes nothing, so a run
    // that evaluates one reading twice is safe.
    if (at >= previous.lastAt - MAX_GAP_MS) return { state: previous, transition: null };
    // Far behind the last one: the clock was reset, or the last time was
    // wrong (a clock jump forward, a bad stored state). Ignoring every
    // reading until the clock caught up would freeze the detector, so the
    // counting starts again. An open incident stays open, and a resolve
    // time now in the future counts from this reading for the quiet period.
    previous = {
      ...previous,
      run: null,
      lastAt: null,
      lastUsableAt: null,
      resolvedAt: previous.resolvedAt === null ? null : Math.min(previous.resolvedAt, at),
    };
  }
  const gap = previous.lastUsableAt !== null && at - previous.lastUsableAt > MAX_GAP_MS;
  const state: DetectorState = { ...previous, lastAt: at, run: gap ? null : previous.run };
  // No data advances nothing and breaks nothing; only the gap above resets.
  if (observation === null) return { state, transition: null };
  state.lastUsableAt = at;

  // A run counts up to its confirmations and no further: a condition held
  // back by the quiet period keeps extending its run, and the count it
  // carries is stored (`monitoring_detector_state.run_count`) and reported
  // (`readings`), both bounded by the largest confirmations the parameter
  // schema allows (params.ts); if that bound changes, revisit the migration's
  // CHECKs with it.
  const extend = (toward: "open" | "escalate" | "resolve", depth: number) =>
    state.run?.toward === toward
      ? {
          toward,
          count: Math.min(state.run.count + 1, rules.confirmations),
          depth: Math.min(state.run.depth, depth),
          since: state.run.since,
        }
      : { toward, count: 1, depth, since: at };

  const open = state.open;
  if (!open) {
    if (observation.depth <= 0) return { state: { ...state, run: null }, transition: null };
    const run = extend("open", observation.depth);
    const quiet = state.resolvedAt !== null && at - state.resolvedAt < rules.quietMs;
    if (run.count < rules.confirmations || quiet) return { state: { ...state, run }, transition: null };
    const severity = rules.severityOf(run.depth);
    return {
      state: { ...state, run: null, open: { depth: run.depth, severity, openedAt: at, since: run.since } },
      transition: {
        kind: "opened",
        severity,
        at,
        since: run.since,
        facts: { ...rules.facts("opened", run.depth), readings: run.count },
      },
    };
  }

  if (observation.recovered) {
    const run = extend("resolve", 0);
    if (run.count < rules.confirmations) return { state: { ...state, run }, transition: null };
    return {
      state: { ...state, run: null, open: null, resolvedAt: at },
      transition: {
        kind: "resolved",
        severity: open.severity,
        at,
        since: run.since,
        // From when the condition started to when its recovery started.
        // Never below zero, though a clock reset can put `open.since` ahead.
        facts: {
          ...rules.facts("resolved", open.depth),
          readings: run.count,
          durationMs: Math.max(0, run.since - open.since),
        },
      },
    };
  }

  // An escalation never lowers the severity, and a rise in severity is one
  // whatever the depth. For one rule both follow from depth, since a deeper
  // level is never less severe; they differ only when the rule changed while
  // the incident was open (battery-charge's levels, say), so the stored depth
  // counts levels the rule no longer has. A deeper reading whose severity is
  // below the incident's is then not an escalation, and a severity above it
  // is one at any depth. fn_monitoring_apply relies on this: the guard
  // trigger on monitoring_incidents (20261209110000) refuses a severity that
  // falls, which would roll back every detector of the microgrid on every
  // check, and it mails an escalation only when the severity rises
  // (20261213100000 header item 4). If severities stop being ordered as
  // SEVERITY_RANK orders them, revisit both.
  const escalates = (depth: number) => {
    const rank = SEVERITY_RANK[rules.severityOf(depth)];
    const held = SEVERITY_RANK[open.severity];
    return rank > held || (depth > open.depth && rank === held);
  };
  if (escalates(observation.depth)) {
    let run = extend("escalate", observation.depth);
    // A run begun under the rule before a change may carry a depth that is
    // no escalation under this one; it starts again from this reading.
    if (!escalates(run.depth)) run = { toward: "escalate", count: 1, depth: observation.depth, since: at };
    if (run.count < rules.confirmations) return { state: { ...state, run }, transition: null };
    const severity = rules.severityOf(run.depth);
    return {
      state: { ...state, run: null, open: { ...open, depth: run.depth, severity } },
      transition: {
        kind: "escalated",
        severity,
        at,
        since: run.since,
        facts: { ...rules.facts("escalated", run.depth), readings: run.count },
      },
    };
  }

  return { state: { ...state, run: null }, transition: null };
}
