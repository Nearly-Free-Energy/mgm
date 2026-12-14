/**
 * Synthetic readings for the detector tests: no real site's values.
 */
import type { SiteNow } from "@/lib/metering/types";
import { meterVoltage, type MeterVoltageParams } from "../detectors/meter-voltage";
import { planEvaluation, type PlannedTransition, type StoredCondition } from "../evaluate";
import type { MonitoringReading, Detector, DetectorState, Subject, Transition } from "../types";

/** A fixed start, and the two-minute schedule RFC #454 § 5 proposes. */
export const T0 = Date.UTC(2026, 0, 5, 9, 0);
export const TICK = 2 * 60_000;

export const SITE: Subject = { kind: "site" };

/** A reading the source answered, with the parts given; every value stamped at the reading's time. */
export function answered(at: number, parts: Partial<Omit<SiteNow, "readAt">> = {}): MonitoringReading {
  return {
    at,
    site: { readAt: at, gateways: [], grid: {}, battery: {}, meters: [], ...parts },
  };
}

/** A reading whose source could not be read. */
export const unreadable = (at: number): MonitoringReading => ({ at, site: null });

/** The readings `build(i)` gives for i = 0.., one TICK apart from T0. */
export const ticks = (count: number, build: (at: number, i: number) => MonitoringReading, from = T0) =>
  Array.from({ length: count }, (_, i) => build(from + i * TICK, i));

export type Played = {
  state: DetectorState | null;
  /** Each transition with the index of the reading that made it. */
  transitions: (Transition & { index: number })[];
};

/** Evaluates `readings` in order, carrying the state from one to the next. */
export function play<P>(
  detector: Detector<P>,
  params: P,
  readings: MonitoringReading[],
  subject: Subject = SITE,
  state: DetectorState | null = null
): Played {
  const transitions: Played["transitions"] = [];
  readings.forEach((reading, index) => {
    const result = detector.evaluate({ reading, subject, state, params });
    state = result.state;
    if (result.transition) transitions.push({ ...result.transition, index });
  });
  return { state, transitions };
}

/** The kinds and indexes only, for compact expectations. */
export const kinds = (played: Played) => played.transitions.map((t) => `${t.kind}@${t.index}`);

/** A reading in which each meter given reads its voltage, stamped at the reading's time (absent where undefined). */
export const meterVolts = (at: number, values: Record<string, number | undefined>): MonitoringReading =>
  answered(at, {
    meters: Object.entries(values).map(([deviceId, value]) => (value === undefined ? { deviceId } : { deviceId, voltageV: { value, at } })),
  });

export type MeterEvent = PlannedTransition & { detector: string; subjectDeviceId: string | null; check: number };

/**
 * Plays meter-voltage's checks through planEvaluation, as the job does: the
 * stored conditions and open incidents carried from one check to the next.
 * Every transition, with the check that made it: the summary's (no device)
 * and the meters'.
 */
export function playMeters(checks: { reading: MonitoringReading; covered: string[] }[], params: MeterVoltageParams) {
  const microgridId = "11111111-1111-4111-8111-111111111111";
  let ids = 0;
  const conditions = new Map<string, StoredCondition>();
  const events: MeterEvent[] = [];
  checks.forEach(({ reading, covered }, check) => {
    const plan = planEvaluation({
      microgridId,
      reading,
      gatewayEdgeIds: [],
      meterDeviceIds: covered,
      conditions: [...conditions.values()],
      rules: [{ detector: "meter-voltage", enabled: true, params }],
      detectors: [meterVoltage as Detector<unknown>],
      newIncidentId: () => `44444444-4444-4444-8444-${String(++ids).padStart(12, "0")}`,
    });
    for (const e of plan.evaluations) {
      const key = e.subjectDeviceId ?? "site";
      let open = conditions.get(key)?.openIncidentId ?? null;
      if (e.transition) {
        events.push({ ...e.transition, detector: e.detector, subjectDeviceId: e.subjectDeviceId, check });
        open = e.transition.kind === "resolved" ? null : e.transition.incidentId;
      }
      conditions.set(key, {
        detector: e.detector,
        subjectEdgeId: null,
        subjectDeviceId: e.subjectDeviceId,
        state: e.state,
        readEvaluatedAt: `t${check}`,
        openIncidentId: open,
      });
    }
  });
  return {
    events,
    summary: events.filter((e) => e.subjectDeviceId === null),
    meters: events.filter((e) => e.subjectDeviceId !== null),
    conditions,
  };
}
