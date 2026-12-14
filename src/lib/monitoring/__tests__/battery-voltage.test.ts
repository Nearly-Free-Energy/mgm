import { describe, expect, it } from "vitest";
import { batteryVoltage, PACK_PLAUSIBLE_V, plausibleBand, type BatteryVoltageParams } from "../detectors/battery-voltage";
import { MAX_GAP_MS } from "../step";
import type { MonitoringReading } from "../types";
import { T0, TICK, answered, kinds, play } from "./helpers";

const PARAMS: BatteryVoltageParams = { warnV: 46, criticalV: 44, cutoffV: 42, confirmations: 3, quietMinutes: 30 };

/**
 * Each entry one reading: pack voltage and direction, `d` discharging, `c`
 * charging, `i` idle, as "45d"; `-` a battery that reports nothing, `45?`
 * a voltage with no power, `45n` a power that is not a number, `NaNd` a
 * voltage that is not a number.
 */
function readings(frames: string[], from = T0): MonitoringReading[] {
  return frames.map((frame, i) => {
    const at = from + i * TICK;
    if (frame === "-") return answered(at);
    const volts = frame.startsWith("NaN") ? Number.NaN : Number.parseFloat(frame);
    const d = frame.at(-1);
    const direction = d === "d" || d === "n" ? "discharging" : d === "c" ? "charging" : "idle";
    const watts = d === "d" ? 800 : d === "c" ? -800 : d === "n" ? Number.NaN : 0;
    return answered(at, {
      battery: {
        voltageV: { value: volts, at },
        ...(d === "?" ? {} : { powerW: { value: watts, at, direction } as const }),
      },
    });
  });
}

describe("battery-voltage", () => {
  it.each<[string, string[], string[]]>([
    ["a single low discharging reading", ["45d", "50d", "50d", "50d"], []],
    ["chatter at the warn level: 46 V is not below it", ["45d", "46d", "45d", "46d", "45d", "46d"], []],
    ["three low discharging readings open", ["45d", "45d", "45d"], ["opened@2"]],
    // Not charging counts, at rest included (decided 12 December 2026 on #454; #456 note 3).
    ["three low readings at rest open", ["45i", "45i", "45i"], ["opened@2"]],
    ["low readings at rest and discharging make one run", ["45d", "45i", "45d"], ["opened@2"]],
    ["a slow drain under the idle band opens", ["45.9i", "45.8i", "45.7i"], ["opened@2"]],
    ["a low voltage while charging is not counted", ["45c", "45c", "45c", "45c"], []],
    ["a charging reading breaks the run", ["45d", "45i", "45c", "45i", "45d"], []],
    ["a start already under the critical level opens on the third", ["43d", "43d", "43d"], ["opened@2"]],
    ["falling under the critical level escalates", ["45d", "45d", "45d", "43d", "43d", "43d"], ["opened@2", "escalated@5"]],
    ["three charging readings resolve", ["45d", "45d", "45d", "50c", "50c", "50c"], ["opened@2", "resolved@5"]],
    ["a recovered voltage at rest does not resolve", ["45d", "45d", "45d", "52i", "52i", "52i", "52d", "52d"], ["opened@2"]],
    ["falling under the critical level at rest escalates", ["45d", "45d", "45d", "43i", "43i", "43i"], ["opened@2", "escalated@5"]],
    ["an idle reading breaks a resolve run", ["45d", "45d", "45d", "50c", "50c", "50i", "50c", "50c", "50c"], ["opened@2", "resolved@8"]],
    ["no power is no data", ["45d", "45d", "45?"], []],
    ["no power breaks no run", ["45d", "45d", "45?", "45d"], ["opened@3"]],
    ["a voltage that is not a number is no data", ["45d", "45d", "NaNd"], []],
    ["a power that is not a number is no data", ["45d", "45d", "45n"], []],
    ["a disabled battery opens nothing", ["-", "-", "-", "-"], []],
    ["an implausible voltage is no data", ["45d", "45d", "48000d"], []],
    // The rule's own band (plausibleBand): 21 V to 92 V for these levels.
    ["a reading in tenths of a volt (452 for 45.2 V) is no data", ["452d", "452d", "452d", "452i"], []],
    ["a reading in millivolts (45200) is no data", ["45200d", "45200d", "45200d"], []],
    ["a reading under half the cut-off is no data", ["20.9d", "20.9d", "20.9d"], []],
    ["a reading at half the cut-off is judged", ["21d", "21d", "21d"], ["opened@2"]],
    ["a reading in another unit breaks no run", ["45d", "45d", "452d", "45d"], ["opened@3"]],
  ])("%s", (_name, frames, expected) => {
    expect(kinds(play(batteryVoltage, PARAMS, readings(frames)))).toEqual(expected);
  });

  it("is a warn, then critical, with the level crossed and the pack voltage read (packV)", () => {
    const { transitions } = play(batteryVoltage, PARAMS, readings(["45d", "45d", "45.5i", "43d", "43d", "43.25d", "50c", "50c", "50.5c"]));
    expect(transitions.map((t) => [t.kind, t.severity, t.facts])).toEqual([
      ["opened", "warn", { packV: 45.5, levelV: 46, readings: 3 }],
      ["escalated", "critical", { packV: 43.25, levelV: 44, readings: 3 }],
      ["resolved", "critical", { packV: 50.5, readings: 3, durationMs: 6 * TICK }],
    ]);
  });

  it("judges only pack voltages in the rule's own band, which never leaves 1 to 1500 V, so a reported packV is always inside fn_monitoring_incident_facts_error's range", () => {
    expect(plausibleBand(PARAMS)).toEqual({ min: 21, max: 92 });
    // At the limits of the parameters' ranges the band is cut to PACK_PLAUSIBLE_V.
    expect(plausibleBand({ warnV: 1000, cutoffV: 1 })).toEqual({ min: PACK_PLAUSIBLE_V.min, max: PACK_PLAUSIBLE_V.max });
    expect(plausibleBand({ warnV: 2, cutoffV: 1 })).toEqual({ min: 1, max: 4 });
    // A 1000 V rule: a 1600 V reading is no data, never a fact of 1600.
    const high: BatteryVoltageParams = { warnV: 1000, criticalV: 900, cutoffV: 800, confirmations: 2, quietMinutes: 5 };
    expect(kinds(play(batteryVoltage, high, readings(["1600i", "1600i", "1600i"])))).toEqual([]);
    const opened = play(batteryVoltage, high, readings(["1499i", "1499i"])).transitions;
    expect(opened.map((t) => t.facts.packV)).toEqual([]);
    const low = play(batteryVoltage, high, readings(["950i", "950i"])).transitions;
    expect(low.map((t) => t.facts.packV)).toEqual([950]);
    for (const t of low) expect(t.facts.packV).toBeGreaterThanOrEqual(PACK_PLAUSIBLE_V.min);
  });

  it("does not combine readings across a gap in time", () => {
    const rows = [...readings(["45d", "45d"]), ...readings(["45d"], T0 + TICK + MAX_GAP_MS + 1)];
    expect(kinds(play(batteryVoltage, PARAMS, rows))).toEqual([]);
  });

  it("opens again only after the quiet period", () => {
    const frames = ["45d", "45d", "45d", "50c", "50c", "50c", ...Array(20).fill("45d")];
    expect(kinds(play(batteryVoltage, PARAMS, readings(frames)))).toEqual(["opened@2", "resolved@5", "opened@20"]);
  });

  it("has no defaults", () => {
    expect(batteryVoltage.defaults).toBeNull();
    expect(batteryVoltage.checkParams(PARAMS)).toEqual({ ok: true, params: PARAMS });
  });

  it.each([
    ["a critical level at the cut-off", { criticalV: 42 }, { field: "criticalV", problem: "cannot_fire" }],
    ["a critical level under the cut-off", { criticalV: 40 }, { field: "criticalV", problem: "cannot_fire" }],
    ["a critical level at the warn level", { criticalV: 46 }, { field: "criticalV", problem: "order" }],
    ["a critical level above the warn level", { criticalV: 48 }, { field: "criticalV", problem: "order" }],
    ["a level of no volts", { cutoffV: 0 }, { field: "cutoffV", problem: "out_of_range" }],
  ])("refuses %s", (_name, change, problem) => {
    const check = batteryVoltage.checkParams({ ...PARAMS, ...change });
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.problems).toContainEqual(problem);
  });
});
