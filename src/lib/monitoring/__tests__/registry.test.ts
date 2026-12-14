import { describe, expect, it } from "vitest";
import { BUNDLED_DETECTORS, DetectorRegistry, createDetectorRegistry } from "../registry";

describe("detector registry", () => {
  it("holds the five bundled detectors, each under its own name", () => {
    const registry = createDetectorRegistry();
    expect(registry.list().map((d) => d.name)).toEqual([
      "gateway-offline",
      "grid-outage",
      "battery-charge",
      "battery-voltage",
      "meter-voltage",
    ]);
    for (const [name, detector] of Object.entries(BUNDLED_DETECTORS)) {
      expect(detector.name).toBe(name);
      expect(registry.resolve(name)).toBe(detector);
    }
  });

  it("refuses a second detector of one name, and forgets one removed", () => {
    const registry = new DetectorRegistry();
    const remove = registry.register(BUNDLED_DETECTORS["grid-outage"]);
    expect(() => registry.register(BUNDLED_DETECTORS["grid-outage"])).toThrow(/already registered/);
    remove();
    expect(registry.resolve("grid-outage")).toBeUndefined();
  });

  it("removes only its own registration", () => {
    const registry = new DetectorRegistry();
    const first = BUNDLED_DETECTORS["grid-outage"];
    const removeFirst = registry.register(first);
    removeFirst();
    // A detector registered under the name since, as when a plugin reloads.
    const second = { ...first };
    registry.register(second);
    removeFirst();
    expect(registry.resolve("grid-outage")).toBe(second);
  });

  it("answers nothing for a name it does not hold", () => {
    expect(createDetectorRegistry().resolve("no-such-detector")).toBeUndefined();
    // meter-voltage is registered since MON 7 (#474).
    expect(createDetectorRegistry().resolve("meter-voltage")).toBe(BUNDLED_DETECTORS["meter-voltage"]);
  });

  it("gives defaults only to the detectors that suit any site, and they pass their own check", () => {
    for (const detector of createDetectorRegistry().list()) {
      if (detector.defaults === null) continue;
      expect(detector.checkParams(detector.defaults)).toEqual({ ok: true, params: detector.defaults });
    }
    expect(BUNDLED_DETECTORS["battery-charge"].defaults).toBeNull();
    expect(BUNDLED_DETECTORS["battery-voltage"].defaults).toBeNull();
    expect(BUNDLED_DETECTORS["meter-voltage"].defaults).toBeNull();
  });
});
