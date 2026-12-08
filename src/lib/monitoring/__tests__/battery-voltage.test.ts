import { describe, expect, it } from "vitest";
import { batteryVoltage, type BatteryVoltageParams } from "../detectors/battery-voltage";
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
    ["a low voltage while charging or idle is not counted", ["45c", "45i", "45c", "45i", "45c"], []],
    ["an idle reading breaks the run", ["45d", "45d", "45i", "45d", "45d"], []],
    ["a start already under the critical level opens on the third", ["43d", "43d", "43d"], ["opened@2"]],
    ["falling under the critical level escalates", ["45d", "45d", "45d", "43d", "43d", "43d"], ["opened@2", "escalated@5"]],
    ["three charging readings resolve", ["45d", "45d", "45d", "50c", "50c", "50c"], ["opened@2", "resolved@5"]],
    ["a recovered voltage at rest does not resolve", ["45d", "45d", "45d", "52i", "52i", "52i", "52d", "52d"], ["opened@2"]],
    ["an idle reading breaks a resolve run", ["45d", "45d", "45d", "50c", "50c", "50i", "50c", "50c", "50c"], ["opened@2", "resolved@8"]],
    ["no power is no data", ["45d", "45d", "45?"], []],
    ["no power breaks no run", ["45d", "45d", "45?", "45d"], ["opened@3"]],
    ["a voltage that is not a number is no data", ["45d", "45d", "NaNd"], []],
    ["a power that is not a number is no data", ["45d", "45d", "45n"], []],
    ["a disabled battery opens nothing", ["-", "-", "-", "-"], []],
    ["an implausible voltage is no data", ["45d", "45d", "48000d"], []],
  ])("%s", (_name, frames, expected) => {
    expect(kinds(play(batteryVoltage, PARAMS, readings(frames)))).toEqual(expected);
  });

  it("is a warn, then critical, with the level crossed", () => {
    const { transitions } = play(batteryVoltage, PARAMS, readings(["45d", "45d", "45d", "43d", "43d", "43d", "50c", "50c", "50c"]));
    expect(transitions.map((t) => [t.kind, t.severity, t.facts.levelV])).toEqual([
      ["opened", "warn", 46],
      ["escalated", "critical", 44],
      ["resolved", "critical", undefined],
    ]);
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
