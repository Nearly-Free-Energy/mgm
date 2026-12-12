/**
 * One microgrid's evaluation (RFC #454 § 4.2, § 4.4, § 5.1): given what the
 * job read (the site's present values, or none when the source could not be
 * read) and what is stored (each condition's state and open incident, and
 * the rules), runs every detector the microgrid's rules allow and plans what
 * fn_monitoring_apply writes: each condition's next state, and each
 * transition with the incident it is about and its notice's facts.
 *
 * Pure: no clock, no database, no network. The new incident's id comes from
 * the caller (`newIncidentId`), so a plan is the same for the same inputs.
 *
 * Rules:
 *   - A detector runs on its rule's params when the microgrid has a rule row
 *     for it, and on its defaults when it has none; a rule with `enabled`
 *     false turns it off, and a detector without defaults (the battery
 *     detectors) stays off until a rule gives it levels (RFC § 4.4,
 *     20261209110000 header item 7). Stored params that its own check
 *     refuses (a detector changed since they were saved) turn it off for
 *     the microgrid too, rather than running it on values it would refuse.
 *     That decision is detectorRuns (./rules-on.ts), shared with the job's
 *     choice not to read a microgrid on which no detector runs (./run.ts).
 *   - The subjects judged are the detector's, for the gateways the source
 *     covers, and every subject a state row is stored for, so a gateway no
 *     longer covered still has its readings judged (as no data) and its
 *     open incident kept. A device subject is not judged: no detector names
 *     one yet.
 *   - An escalation or resolution names the condition's open incident; one
 *     whose condition has none stored (which apply would refuse as stale)
 *     is left out, and the state is still written.
 */
import { detectorRuns } from "./rules-on";
import type { Detector, DetectorState, MonitoringReading, Subject, Transition } from "./types";

/** One stored condition of the microgrid, as fn_monitoring_due answered it. */
export type StoredCondition = {
  detector: string;
  subjectEdgeId: string | null;
  subjectDeviceId: string | null;
  /** The stored state, or null when none is stored or it is from before Monitoring was last turned on. */
  state: DetectorState | null;
  /** The row's last evaluation as fn_monitoring_due gave it, handed back to apply unchanged; null when no row is stored. */
  readEvaluatedAt: string | null;
  /** The condition's open incident, or null. */
  openIncidentId: string | null;
};

export type StoredRule = { detector: string; enabled: boolean; params: unknown };

/** A notice's facts, before the topic's shape parses them (incident-topic.ts). */
export type NoticeFactsDraft = Readonly<Record<string, string | number>>;

export type PlannedTransition = Transition & {
  /** The incident: a new id for `opened`, else the condition's open incident. */
  incidentId: string;
  noticeFacts: NoticeFactsDraft;
};

export type PlannedEvaluation = {
  detector: string;
  subjectEdgeId: string | null;
  subjectDeviceId: string | null;
  readEvaluatedAt: string | null;
  state: DetectorState;
  transition: PlannedTransition | null;
};

export type SkippedDetector = { detector: string; reason: "disabled" | "no_levels" | "params_invalid" };

export type EvaluationPlan = {
  evaluations: PlannedEvaluation[];
  /** Detectors that did not run, and why. */
  skipped: SkippedDetector[];
};

export type EvaluationInput = {
  microgridId: string;
  reading: MonitoringReading;
  /** The gateways the source covers, by MGM edge id. */
  gatewayEdgeIds: readonly string[];
  conditions: readonly StoredCondition[];
  rules: readonly StoredRule[];
  detectors: readonly Detector<unknown>[];
  newIncidentId(): string;
};

const subjectOf = (condition: StoredCondition): Subject | null => {
  if (condition.subjectDeviceId !== null) return null;
  if (condition.subjectEdgeId !== null) return { kind: "gateway", edgeId: condition.subjectEdgeId };
  return { kind: "site" };
};

const sameSubject = (a: Subject, b: Subject) =>
  a.kind === b.kind && (a.kind === "site" || (b.kind === "gateway" && a.edgeId === b.edgeId));

const edgeOf = (subject: Subject) => (subject.kind === "gateway" ? subject.edgeId : null);

export function planEvaluation(input: EvaluationInput): EvaluationPlan {
  const evaluations: PlannedEvaluation[] = [];
  const skipped: SkippedDetector[] = [];
  const detectors = [...input.detectors].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const detector of detectors) {
    const rule = input.rules.find((entry) => entry.detector === detector.name);
    const raw = rule ? rule.params : detector.defaults;
    // Whether it runs is decided in ./rules-on.ts, which the job's skip of a
    // microgrid with nothing to run (./run.ts) reads too; here only the
    // reason it does not run is named.
    if (!detectorRuns(detector, rule)) {
      const reason = rule && !rule.enabled ? "disabled" : raw === null || raw === undefined ? "no_levels" : "params_invalid";
      skipped.push({ detector: detector.name, reason });
      continue;
    }
    const checked = detector.checkParams(raw);
    if (!checked.ok) {
      // Not reached: detectorRuns has just asked the same check.
      skipped.push({ detector: detector.name, reason: "params_invalid" });
      continue;
    }

    const stored = input.conditions.filter((condition) => condition.detector === detector.name);
    const subjects = [...detector.subjects(input.gatewayEdgeIds)];
    for (const condition of stored) {
      const subject = subjectOf(condition);
      if (subject && !subjects.some((known) => sameSubject(known, subject))) subjects.push(subject);
    }

    for (const subject of subjects) {
      const condition = stored.find((entry) => {
        const own = subjectOf(entry);
        return own !== null && sameSubject(own, subject);
      });
      const result = detector.evaluate({
        reading: input.reading,
        subject,
        state: condition?.state ?? null,
        params: checked.params,
      });
      let transition: PlannedTransition | null = null;
      if (result.transition) {
        const t = result.transition;
        const incidentId = t.kind === "opened" ? input.newIncidentId() : condition?.openIncidentId ?? null;
        if (incidentId !== null) {
          const startedAt = t.kind === "opened" ? t.since : condition?.state?.open?.since ?? t.since;
          transition = {
            ...t,
            incidentId,
            noticeFacts: {
              ...t.facts,
              microgridId: input.microgridId,
              incidentId,
              detector: detector.name,
              subject: subject.kind,
              startedAt,
              at: t.at,
            },
          };
        }
      }
      evaluations.push({
        detector: detector.name,
        subjectEdgeId: edgeOf(subject),
        subjectDeviceId: null,
        readEvaluatedAt: condition?.readEvaluatedAt ?? null,
        state: result.state,
        transition,
      });
    }
  }
  return { evaluations, skipped };
}
