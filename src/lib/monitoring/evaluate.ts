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
 *   - The subjects judged are the detector's, for the gateways and meters
 *     the source covers, and every subject a state row is stored for, so a
 *     gateway no longer covered still has its readings judged (as no data)
 *     and its open incident kept. A meter no longer covered is judged so
 *     only while its condition has an open incident; one with none is not
 *     carried (its row stays as it was, and is judged again if the meter
 *     is covered again), so a meter that left coverage (past the cap, its
 *     tenant link ended, its type changed) cannot crowd the evaluation.
 *   - At most APPLY_EVALUATIONS_MAX evaluations: fn_monitoring_apply refuses
 *     a microgrid with more, for every detector at once. Every subject that
 *     is not a meter is always kept; meters fill what is left, those whose
 *     condition has an open incident first (so it can still resolve), then
 *     the covered ones in the order the read gave them (by id). A meter left
 *     out is not judged this time and is counted in `metersLeftOut`.
 *   - A detector that judges meters and summarizes them (`summarize`,
 *     meter-voltage) has its site subject judged from its meters' states
 *     after this reading, once every meter is judged. Only that summary's
 *     transitions hand a notice over: a meter's transition is planned with
 *     no notice (`noticeFacts` null), decision 10 enforced again by
 *     fn_monitoring_apply (20261213110000), which refuses a meter's
 *     transition that carries one.
 *   - An escalation or resolution names the condition's open incident; one
 *     whose condition has none stored (which apply would refuse as stale)
 *     is left out, and the state is still written.
 */
import { detectorRuns } from "./rules-on";
import type { Detector, DetectorResult, DetectorState, MonitoringReading, Subject, Transition } from "./types";

/**
 * The most evaluations fn_monitoring_apply takes for one microgrid
 * (20261213110000, raised from 64): the site and gateway subjects of every
 * detector, and up to METER_SUBJECTS_MAX meters. sql-mirror.test.ts reads
 * the number from the newest fn_monitoring_apply; if either changes, change
 * both.
 */
export const APPLY_EVALUATIONS_MAX = 256;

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
  /** The notice's facts; null for a meter's transition, which hands no notice over (decision 10). */
  noticeFacts: NoticeFactsDraft | null;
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
  /** Meters not judged this time because the evaluation was full (APPLY_EVALUATIONS_MAX). */
  metersLeftOut: number;
};

export type EvaluationInput = {
  microgridId: string;
  reading: MonitoringReading;
  /** The gateways the source covers, by MGM edge id. */
  gatewayEdgeIds: readonly string[];
  /** The meters the source covers, by MGM device id, in the read's order. */
  meterDeviceIds: readonly string[];
  conditions: readonly StoredCondition[];
  rules: readonly StoredRule[];
  detectors: readonly Detector<unknown>[];
  newIncidentId(): string;
};

const subjectOf = (condition: StoredCondition): Subject => {
  if (condition.subjectDeviceId !== null) return { kind: "meter", deviceId: condition.subjectDeviceId };
  if (condition.subjectEdgeId !== null) return { kind: "gateway", edgeId: condition.subjectEdgeId };
  return { kind: "site" };
};

const sameSubject = (a: Subject, b: Subject) =>
  a.kind === b.kind &&
  (a.kind === "site" ||
    (a.kind === "gateway" && b.kind === "gateway" && a.edgeId === b.edgeId) ||
    (a.kind === "meter" && b.kind === "meter" && a.deviceId === b.deviceId));

const edgeOf = (subject: Subject) => (subject.kind === "gateway" ? subject.edgeId : null);
const deviceOf = (subject: Subject) => (subject.kind === "meter" ? subject.deviceId : null);

/** A detector that runs, with its checked params, the subjects it judges and its stored conditions. */
type Running = {
  detector: Detector<unknown>;
  params: unknown;
  subjects: Subject[];
  stored: StoredCondition[];
};

const conditionFor = (stored: readonly StoredCondition[], subject: Subject) =>
  stored.find((entry) => sameSubject(subjectOf(entry), subject));

/** Whether a stored condition has an open incident, as stored. */
const isOpen = (condition: StoredCondition | undefined) =>
  condition !== undefined && (condition.openIncidentId !== null || condition.state?.open != null);

export function planEvaluation(input: EvaluationInput): EvaluationPlan {
  const evaluations: PlannedEvaluation[] = [];
  const skipped: SkippedDetector[] = [];
  const detectors = [...input.detectors].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const covered = { gatewayEdgeIds: input.gatewayEdgeIds, meterDeviceIds: input.meterDeviceIds };

  // 1. The detectors that run, and the subjects each judges.
  const running: Running[] = [];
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
    const subjects = [...detector.subjects(covered)];
    for (const condition of stored) {
      const subject = subjectOf(condition);
      if (subjects.some((known) => sameSubject(known, subject))) continue;
      // A meter no longer covered is carried only while its condition is open.
      if (subject.kind === "meter" && !isOpen(condition)) continue;
      subjects.push(subject);
    }
    running.push({ detector, params: checked.params, subjects, stored });
  }

  // 2. The bound: every subject that is not a meter, then meters, open first.
  const fixed = running.reduce((n, r) => n + r.subjects.filter((s) => s.kind !== "meter").length, 0);
  const meters = running.flatMap((r, order) =>
    r.subjects.flatMap((subject, index) =>
      subject.kind === "meter" ? [{ r, subject, open: isOpen(conditionFor(r.stored, subject)), order, index }] : []
    )
  );
  const room = Math.max(0, APPLY_EVALUATIONS_MAX - fixed);
  const kept = new Set(
    [...meters]
      .sort((a, b) => Number(b.open) - Number(a.open) || a.order - b.order || a.index - b.index)
      .slice(0, room)
      .map((m) => m.subject)
  );
  const metersLeftOut = meters.length - kept.size;

  // 3. Each detector's subjects, its meters before a summary of them.
  for (const { detector, params, subjects: all, stored } of running) {
    const subjects = all.filter((subject) => subject.kind !== "meter" || kept.has(subject));
    const plan = (subject: Subject, result: DetectorResult): PlannedEvaluation => {
      const condition = conditionFor(stored, subject);
      let transition: PlannedTransition | null = null;
      if (result.transition) {
        const t = result.transition;
        const incidentId = t.kind === "opened" ? input.newIncidentId() : condition?.openIncidentId ?? null;
        if (incidentId !== null) {
          const startedAt = t.kind === "opened" ? t.since : condition?.state?.open?.since ?? t.since;
          transition = {
            ...t,
            incidentId,
            noticeFacts:
              subject.kind === "meter"
                ? null
                : {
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
      return {
        detector: detector.name,
        subjectEdgeId: edgeOf(subject),
        subjectDeviceId: deviceOf(subject),
        readEvaluatedAt: condition?.readEvaluatedAt ?? null,
        state: result.state,
        transition,
      };
    };
    const judge = (subject: Subject) =>
      detector.evaluate({ reading: input.reading, subject, state: conditionFor(stored, subject)?.state ?? null, params });

    if (!detector.summarize) {
      for (const subject of subjects) evaluations.push(plan(subject, judge(subject)));
      continue;
    }
    const judged = subjects
      .filter((subject) => subject.kind === "meter")
      .map((subject) => ({ subject, result: judge(subject) }));
    for (const subject of subjects) {
      if (subject.kind === "meter") continue;
      if (subject.kind !== "site") {
        evaluations.push(plan(subject, judge(subject)));
        continue;
      }
      const result = detector.summarize({
        reading: input.reading,
        params,
        state: conditionFor(stored, subject)?.state ?? null,
        meters: judged.map(({ subject: meter, result: r }) => ({
          deviceId: (meter as Extract<Subject, { kind: "meter" }>).deviceId,
          state: r.state,
          previous: conditionFor(stored, meter)?.state ?? null,
          transition: r.transition,
        })),
      });
      evaluations.push(plan(subject, result));
    }
    for (const { subject, result } of judged) evaluations.push(plan(subject, result));
  }
  return { evaluations, skipped, metersLeftOut };
}
