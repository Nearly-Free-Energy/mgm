import { describe, expect, it } from "vitest";
import { batteryCharge, type BatteryChargeParams } from "../detectors/battery-charge";
import { MAX_GAP_MS } from "../step";
import type { MonitoringReading } from "../types";
import { T0, TICK, answered, kinds, play } from "./helpers";

const PARAMS: BatteryChargeParams = {
  levelsPct: [40, 30],
  reservePct: 20,
  cutoffPct: 10,
  marginPct: 5,
  confirmations: 3,
  quietMinutes: 30,
};

/** Each entry one reading's state of charge, %; `null` a battery that reports none. */
function readings(socs: (number | null)[], from = T0): MonitoringReading[] {
  return socs.map((soc, i) => {
    const at = from + i * TICK;
    return answered(at, { battery: soc === null ? {} : { socPct: { value: soc, at } } });
  });
}

describe("battery-charge", () => {
  it.each<[string, (number | null)[], string[]]>([
    ["a single low reading", [35, 60, 60, 60], []],
    ["chatter at a level: 41 is above it", [40, 41, 40, 41, 40, 41], []],
    ["three at or under the first level open", [40, 39, 38], ["opened@2"]],
    ["falling through each level opens, then escalates twice", [38, 38, 38, 28, 28, 28, 18, 18, 18], ["opened@2", "escalated@5", "escalated@8"]],
    ["a start under the reserve opens critical at once, on the third", [15, 15, 15], ["opened@2"]],
    ["rising above the highest level plus the margin resolves", [38, 38, 38, 46, 46, 46], ["opened@2", "resolved@5"]],
    ["the highest level plus the margin itself does not resolve", [38, 38, 38, 45, 45, 45], ["opened@2"]],
    ["a partial recovery neither escalates nor resolves", [28, 28, 28, 35, 42, 44, 35], ["opened@2"]],
    ["a reading with no charge is no data", [38, 38, null], []],
    ["a reading with no charge breaks no run", [38, 38, null, 38], ["opened@3"]],
    ["a charge that is not a number is no data", [38, 38, NaN], []],
    ["a charge that is not a number breaks no run", [38, 38, NaN, 38], ["opened@3"]],
    ["a battery that reports nothing opens nothing", [null, null, null, null], []],
    ["an implausible charge is no data", [38, 38, 140], []],
  ])("%s", (_name, socs, expected) => {
    expect(kinds(play(batteryCharge, PARAMS, readings(socs)))).toEqual(expected);
  });

  it("gives each change its level and severity", () => {
    const { transitions } = play(batteryCharge, PARAMS, readings([38, 38, 38, 28, 28, 28, 18, 18, 18, 50, 50, 50]));
    expect(transitions.map((t) => [t.kind, t.severity, t.facts.levelPct ?? t.facts.restorePct])).toEqual([
      ["opened", "warn", 40],
      ["escalated", "warn", 30],
      ["escalated", "critical", 20],
      ["resolved", "critical", 45],
    ]);
    expect(transitions[3].facts).toMatchObject({ socPct: 50, durationMs: 9 * TICK });
  });

  it("drains through three warn levels to the reserve: opened warn, escalated warn twice, escalated critical, resolved; only the last escalation raises the severity", () => {
    const params = { levelsPct: [60, 40, 30], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 2, quietMinutes: 5 };
    // 70 (nothing), then 55, 35, 25 and 15 two readings each, then 70.
    const { transitions } = play(batteryCharge, params, readings([70, 55, 55, 35, 35, 25, 25, 15, 15, 70, 70]));
    expect(transitions.map((t) => [t.kind, t.severity, t.facts.levelPct ?? t.facts.restorePct])).toEqual([
      ["opened", "warn", 60],
      ["escalated", "warn", 40],
      ["escalated", "warn", 30],
      ["escalated", "critical", 20],
      ["resolved", "critical", 65],
    ]);
    // What fn_monitoring_apply hands to Notifying (20261213100000 header item
    // 4): each opening and resolution, and an escalation only where it
    // raises the severity. Three notices, not five.
    let severity: string | null = null;
    const handed = transitions.filter((t) => {
      const raises = t.kind !== "escalated" || t.severity !== severity;
      severity = t.severity;
      return raises;
    });
    expect(handed.map((t) => `${t.kind}:${t.severity}`)).toEqual(["opened:warn", "escalated:critical", "resolved:critical"]);
  });

  describe("a rule changed while its incident is open", () => {
    const reserveOnly = { levelsPct: [], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 2, quietMinutes: 5 };
    const fourLevels = { levelsPct: [60, 50, 40, 30], reservePct: 10, cutoffPct: 5, marginPct: 5, confirmations: 2, quietMinutes: 5 };

    it("never lowers the severity: a critical incident under the new rule's deeper warn level is not escalated, and is at its reserve", () => {
      const before = play(batteryCharge, reserveOnly, readings([18, 18]));
      expect(before.transitions.map((t) => [t.kind, t.severity])).toEqual([["opened", "critical"]]);
      // 18% is four levels deep under the new rule, all warn: no escalation to warn.
      const after = play(batteryCharge, fourLevels, readings([18, 18, 18, 9, 9], T0 + 2 * TICK), undefined, before.state);
      expect(after.transitions.map((t) => [t.kind, t.severity, t.facts.levelPct, t.index])).toEqual([["escalated", "critical", 10, 4]]);
      expect(after.state?.open).toMatchObject({ severity: "critical", depth: 5 });
    });

    it("raises the severity when the new rule puts the charge at its reserve, at a shallower depth", () => {
      const before = play(batteryCharge, fourLevels, readings([35, 35]));
      expect(before.transitions.map((t) => [t.kind, t.severity, t.facts.levelPct])).toEqual([["opened", "warn", 40]]);
      // 35% is the reserve-only rule's one level, its reserve.
      const after = play(batteryCharge, { ...reserveOnly, reservePct: 40 }, readings([35, 35], T0 + 2 * TICK), undefined, before.state);
      expect(after.transitions.map((t) => [t.kind, t.severity, t.facts.levelPct])).toEqual([["escalated", "critical", 40]]);
      expect(after.state?.open).toMatchObject({ severity: "critical", depth: 1 });
    });
  });

  it("never gives facts without the charge read", () => {
    const { transitions } = play(batteryCharge, PARAMS, readings([38, 38, 38, null, 28, 28, 28, 50, 50, 50]));
    expect(transitions).toHaveLength(3);
    for (const t of transitions) expect(typeof t.facts.socPct, t.kind).toBe("number");
  });

  it("opens at the shallowest level the whole run reached", () => {
    const { transitions } = play(batteryCharge, PARAMS, readings([15, 28, 15]));
    expect(transitions[0]).toMatchObject({ kind: "opened", severity: "warn", facts: { levelPct: 30, socPct: 15 } });
  });

  it("does not combine readings across a gap in time", () => {
    const rows = [...readings([38, 38]), ...readings([38], T0 + TICK + MAX_GAP_MS + 1)];
    expect(kinds(play(batteryCharge, PARAMS, rows))).toEqual([]);
  });

  it("opens again only after the quiet period", () => {
    const socs = [38, 38, 38, 50, 50, 50, ...Array(20).fill(38)];
    expect(kinds(play(batteryCharge, PARAMS, readings(socs)))).toEqual(["opened@2", "resolved@5", "opened@20"]);
  });

  it("has no defaults: it stays off until a site's levels are entered", () => {
    expect(batteryCharge.defaults).toBeNull();
    expect(batteryCharge.checkParams(PARAMS)).toEqual({ ok: true, params: PARAMS });
    expect(batteryCharge.checkParams({ ...PARAMS, levelsPct: [] }).ok).toBe(true);
    // With no warn levels, the reserve is the highest level the margin is added to.
    expect(batteryCharge.checkParams({ ...PARAMS, levelsPct: [], reservePct: 95, marginPct: 5 })).toEqual({
      ok: false,
      problems: [{ field: "marginPct", problem: "cannot_resolve" }],
    });
  });

  it.each([
    ["a reserve at the cut-off", { reservePct: 10 }, { field: "reservePct", problem: "cannot_fire" }],
    ["a reserve under the cut-off", { reservePct: 5 }, { field: "reservePct", problem: "cannot_fire" }],
    ["levels out of order", { levelsPct: [30, 40] }, { field: "levelsPct", problem: "order" }],
    ["a repeated level", { levelsPct: [40, 40] }, { field: "levelsPct", problem: "order" }],
    ["a level at the reserve", { levelsPct: [40, 20] }, { field: "levelsPct", problem: "order" }],
    ["a resolve above 100 %", { levelsPct: [96], marginPct: 5 }, { field: "marginPct", problem: "cannot_resolve" }],
    ["too many levels", { levelsPct: [90, 80, 70, 60, 50, 40] }, { field: "levelsPct", problem: "out_of_range" }],
    ["a level that is not a whole percent", { levelsPct: [40.5] }, { field: "levelsPct", problem: "not_a_number" }],
    ["no levels list", { levelsPct: undefined }, { field: "levelsPct", problem: "missing" }],
  ])("refuses %s", (_name, change, problem) => {
    const raw = Object.fromEntries(Object.entries({ ...PARAMS, ...change }).filter(([, v]) => v !== undefined));
    const check = batteryCharge.checkParams(raw);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.problems).toContainEqual(problem);
  });
});
