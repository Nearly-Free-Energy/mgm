/**
 * Which detectors the scheduled check runs on a microgrid, from its stored
 * rules (RFC #454 § 4.4): what the rules page and the monitoring.checking
 * watcher mean by a rule being on (MON 6, #473).
 *
 * Decided as the scheduled check decides it (planEvaluation in
 * ./evaluate.ts, MON 5 #472; 20261209110000 header item 7): a detector
 * runs on its stored rule's params when the microgrid has a rule for it and
 * that rule is enabled, and on its defaults when it has none; a rule with
 * `enabled` false turns it off, a detector with no defaults (the battery
 * detectors) stays off until a rule gives it levels, and stored params its
 * own check refuses turn it off too. If planEvaluation comes to decide
 * otherwise, revisit, or a microgrid the check runs nothing on is reported
 * as being checked, or the reverse.
 *
 * Pure: no clock, no I/O.
 */
import type { Detector } from "./types";

/** A stored rule as the decision reads it: a monitoring_rules row, or fn_monitoring_due's `rules` entry. */
export type RuleOnInput = { detector: string; enabled: boolean; params: unknown };

/** Whether the scheduled check runs `detector`, given the microgrid's rule for it, if any. */
export function detectorRuns(detector: Detector<unknown>, rule: RuleOnInput | undefined): boolean {
  if (rule && !rule.enabled) return false;
  const raw = rule ? rule.params : detector.defaults;
  if (raw === null || raw === undefined) return false;
  return detector.checkParams(raw).ok;
}

/** Whether the scheduled check runs any of `detectors` on a microgrid with these stored rules. */
export function anyDetectorRuns(rules: readonly RuleOnInput[], detectors: readonly Detector<unknown>[]): boolean {
  return detectors.some((detector) =>
    detectorRuns(
      detector,
      rules.find((rule) => rule.detector === detector.name)
    )
  );
}

/**
 * Whether the scheduled check runs a detector that judges the tenants'
 * meters on a microgrid with these stored rules: one with `summarize`, the
 * mark of a detector that judges meters (./types.ts; meter-voltage, MON 7
 * #474). The job reads the meters' links and voltages only when this holds
 * (./run.ts, src/lib/metering/site-reader.ts). If a detector comes to judge
 * meters without a summary, mark it another way and revisit this, or it
 * gets no meters to judge.
 */
export function meterDetectorRuns(rules: readonly RuleOnInput[], detectors: readonly Detector<unknown>[]): boolean {
  return anyDetectorRuns(
    rules,
    detectors.filter((detector) => detector.summarize !== undefined)
  );
}
