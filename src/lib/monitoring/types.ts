/**
 * The detector contract (RFC #454 § 4.2): the present reading, the stored
 * state for one microgrid, detector and subject, and the rule's parameters
 * go in; the next state and at most one transition come out.
 *
 * Pure: no clock but the reading's own time, no database, no network, and no
 * OpenEMS type. A site's present values come in Metering's provider-neutral
 * shape (`SiteNow`, `@/lib/metering/types`), imported as a type only.
 */
import type { SiteNow } from "@/lib/metering/types";

export type Severity = "warn" | "critical";

/**
 * One check of a microgrid: when it ran (epoch ms), and what the source
 * answered, or `null` when the source could not be read at all. `at` orders
 * the checks and measures the gaps between them; a value's freshness is
 * judged against `site.readAt`, the source's own read time, so `at` may be
 * taken before the read finishes (`isFresh` in step.ts).
 */
export type MonitoringReading = { at: number; site: SiteNow | null };

/**
 * What a condition is about: the site (a grid outage, an unreadable
 * backend), one gateway, by MGM's edge id, or one meter, by MGM's device id
 * (meter-voltage, MON 7 #474). A meter's condition never hands a notice
 * over (decision 10; PlannedTransition.noticeFacts in ./evaluate.ts).
 */
export type Subject = { kind: "site" } | { kind: "gateway"; edgeId: string } | { kind: "meter"; deviceId: string };

/** What a present read covered, by MGM id, as the source's sources were chosen (Metering's pickSiteNowSources). */
export type CoveredSubjects = { gatewayEdgeIds: readonly string[]; meterDeviceIds: readonly string[] };

export type TransitionKind = "opened" | "escalated" | "resolved";

/** Numbers only (a level, a threshold, a count, a duration): no free text. */
export type Facts = Readonly<Record<string, number>>;

export type Transition = {
  kind: TransitionKind;
  /** The incident's severity after the transition; for `resolved`, the last it had. */
  severity: Severity;
  /** The time of the reading that confirmed it. */
  at: number;
  /** The time of the first reading of the run that confirmed it. */
  since: number;
  facts: Facts;
};

/**
 * What a detector keeps between checks for one subject. `depth` is how deep
 * a condition is on the detector's own scale (1 the first level, higher
 * deeper); 0 is not used in a stored state.
 */
export type DetectorState = {
  /** The open incident, or null. `since` is when its condition started. */
  open: { depth: number; severity: Severity; openedAt: number; since: number } | null;
  /** Readings in a row toward the next change, and the shallowest depth among them. */
  run: { toward: "open" | "escalate" | "resolve"; count: number; depth: number; since: number } | null;
  /**
   * The last reading evaluated. A reading at it, or up to MAX_GAP_MS before
   * it, changes nothing; one further back starts the counting again (step.ts).
   */
  lastAt: number | null;
  /** The last reading that held a usable value. */
  lastUsableAt: number | null;
  /** When the last incident resolved, for the quiet period. */
  resolvedAt: number | null;
};

export type DetectorResult = { state: DetectorState; transition: Transition | null };

/** Why a rule's parameters were refused, by field. */
export type ParamsProblem = {
  field: string;
  problem: "missing" | "unknown" | "not_a_number" | "out_of_range" | "order" | "cannot_fire" | "cannot_resolve";
};

export type ParamsCheck<P> = { ok: true; params: P } | { ok: false; problems: ParamsProblem[] };

/**
 * What a detector's summary of its meters is given: the reading, its rule's
 * params, the site subject's own stored state, and each meter judged in
 * this evaluation with its state after the reading and the transition the
 * reading made, if any.
 */
export type SummaryInput<P> = {
  reading: MonitoringReading;
  params: P;
  state: DetectorState | null;
  /**
   * Each meter judged on this reading: its state after it (`state`), the
   * state stored before it (`previous`, null when none was), and its
   * transition.
   */
  meters: readonly { deviceId: string; state: DetectorState; previous: DetectorState | null; transition: Transition | null }[];
};

export type DetectorInput<P> = {
  reading: MonitoringReading;
  subject: Subject;
  /** The stored state, or null when none is stored yet (or it was reset). */
  state: DetectorState | null;
  params: P;
};

export interface Detector<P> {
  readonly name: string;
  /** Parameters that suit any site, or null when it has none and stays off until levels are entered. */
  readonly defaults: P | null;
  /** Refuses parameters out of range, out of order, or that could never fire or resolve. */
  checkParams(raw: unknown): ParamsCheck<P>;
  /**
   * The subjects it judges, given the gateways and meters the read covered
   * (MGM ids), as stored, not as read.
   */
  subjects(covered: CoveredSubjects): Subject[];
  evaluate(input: DetectorInput<P>): DetectorResult;
  /**
   * For a detector that judges meters: its site subject's condition, judged
   * from the meters' after each of them (planEvaluation calls it in place of
   * `evaluate` for the site subject, after every meter). Its transitions
   * are the only ones of the detector that hand a notice over; a meter's
   * hand over none (decision 10).
   */
  summarize?(input: SummaryInput<P>): DetectorResult;
}
