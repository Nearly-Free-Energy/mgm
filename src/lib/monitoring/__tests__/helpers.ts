/**
 * Synthetic readings for the detector tests: no real site's values.
 */
import type { SiteNow } from "@/lib/metering/types";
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
