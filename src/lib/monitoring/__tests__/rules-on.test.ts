/**
 * Which detectors the scheduled check runs on a microgrid (../rules-on.ts,
 * MON 6 #473): decided as MON 5's planEvaluation decides it, so the rules
 * page and the monitoring.checking watcher call a microgrid unchecked by
 * choice exactly when the check runs nothing on it.
 */
import { describe, expect, it } from "vitest";
import { createDetectorRegistry } from "../registry";
import { anyDetectorRuns, detectorRuns, meterDetectorRuns } from "../rules-on";

const registry = createDetectorRegistry();
const detectors = registry.list();
const detector = (name: string) => {
  const found = registry.resolve(name);
  if (!found) throw new Error(`no detector ${name}`);
  return found;
};
const GRID = { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 };
const BATTERY = { levelsPct: [40], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 3, quietMinutes: 30 };

describe("detectorRuns", () => {
  it("runs a detector with defaults and no rule, and one whose rule is on with params its check accepts", () => {
    expect(detectorRuns(detector("grid-outage"), undefined)).toBe(true);
    expect(detectorRuns(detector("grid-outage"), { detector: "grid-outage", enabled: true, params: GRID })).toBe(true);
    expect(detectorRuns(detector("battery-charge"), { detector: "battery-charge", enabled: true, params: BATTERY })).toBe(true);
  });

  it("does not run one whose rule is off, one with no defaults and no rule, or one whose stored params its check refuses", () => {
    expect(detectorRuns(detector("grid-outage"), { detector: "grid-outage", enabled: false, params: GRID })).toBe(false);
    expect(detectorRuns(detector("battery-charge"), undefined)).toBe(false);
    // A rule saved with only the reserve (no warn levels) runs too.
    expect(detectorRuns(detector("battery-charge"), { detector: "battery-charge", enabled: true, params: { ...BATTERY, levelsPct: [] } })).toBe(true);
    expect(detectorRuns(detector("grid-outage"), { detector: "grid-outage", enabled: true, params: { ...GRID, restoreV: 40 } })).toBe(false);
  });
});

describe("anyDetectorRuns", () => {
  it("is true for a microgrid with no rule (the gateway and grid checks run on their defaults)", () => {
    expect(anyDetectorRuns([], detectors)).toBe(true);
  });

  it("is false with both rules a person can set turned off, as the battery detectors have no defaults", () => {
    const off = [
      { detector: "gateway-offline", enabled: false, params: { confirmations: 3, quietMinutes: 30 } },
      { detector: "grid-outage", enabled: false, params: GRID },
    ];
    expect(anyDetectorRuns(off, detectors)).toBe(false);
    // A battery rule with levels keeps the check running.
    expect(anyDetectorRuns([...off, { detector: "battery-charge", enabled: true, params: BATTERY }], detectors)).toBe(true);
    // A rule for a detector no longer installed runs nothing.
    expect(anyDetectorRuns([...off, { detector: "retired", enabled: true, params: {} }], detectors)).toBe(false);
  });
});

describe("meterDetectorRuns", () => {
  const METERS = { warnV: 207, criticalV: 196, restoreV: 216, confirmations: 3, quietMinutes: 30 };
  it("is true only while meter-voltage, the one detector that judges meters, runs", () => {
    expect(detectors.filter((d) => d.summarize).map((d) => d.name)).toEqual(["meter-voltage"]);
    expect(meterDetectorRuns([], detectors)).toBe(false);
    expect(meterDetectorRuns([{ detector: "meter-voltage", enabled: true, params: METERS }], detectors)).toBe(true);
    expect(meterDetectorRuns([{ detector: "meter-voltage", enabled: false, params: METERS }], detectors)).toBe(false);
    expect(meterDetectorRuns([{ detector: "meter-voltage", enabled: true, params: { ...METERS, restoreV: 200 } }], detectors)).toBe(false);
    // Other detectors running do not read the meters.
    expect(meterDetectorRuns([{ detector: "battery-charge", enabled: true, params: BATTERY }], detectors)).toBe(false);
  });
});
