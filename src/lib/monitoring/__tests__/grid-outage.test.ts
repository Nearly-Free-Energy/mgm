import { describe, expect, it } from "vitest";
import { gridOutage, type GridOutageParams } from "../detectors/grid-outage";
import { MAX_GAP_MS, MAX_SKEW_MS, STALE_MS } from "../step";
import type { SiteNow } from "@/lib/metering/types";
import type { MonitoringReading } from "../types";
import { T0, TICK, answered, kinds, play, ticks, unreadable } from "./helpers";

const PARAMS: GridOutageParams = { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 };

/** Each entry one reading's phases in V; `null` a reading with no grid values, a number alone L1 only. */
type Phases = number | [number, number, number] | null;

function readings(phases: Phases[], from = T0): MonitoringReading[] {
  return phases.map((entry, i) => {
    const at = from + i * TICK;
    if (entry === null) return answered(at);
    const [l1, l2, l3] = typeof entry === "number" ? [entry] : entry;
    const grid: SiteNow["grid"] = {};
    if (l1 !== undefined) grid.l1 = { value: l1, at };
    if (l2 !== undefined) grid.l2 = { value: l2, at };
    if (l3 !== undefined) grid.l3 = { value: l3, at };
    return answered(at, { grid });
  });
}

const OUT: [number, number, number] = [0, 0, 0];
const UP: [number, number, number] = [231, 229, 230];

describe("grid-outage", () => {
  it.each<[string, Phases[], string[]]>([
    ["a single dark reading", [OUT, UP, UP, UP], []],
    ["chatter at the floor: 50 V is not below it", [49, 50, 49, 50, 49, 50], []],
    ["chatter around the confirmation count", [OUT, OUT, UP, OUT, OUT, UP], []],
    ["three dark readings open; three back resolve", [OUT, OUT, OUT, UP, UP, UP], ["opened@2", "resolved@5"]],
    ["a start with the grid already out opens only on the third", [OUT, OUT, OUT], ["opened@2"]],
    ["one phase up is not an outage", [[0, 0, 230], [0, 0, 230], [0, 0, 230]], []],
    ["a single-phase meter with no L2 or L3", [0, 0, 0, 230, 230, 230], ["opened@2", "resolved@5"]],
    ["any phase back at the restore level resolves", [OUT, OUT, OUT, [100, 0, 0], [100, 0, 0], [100, 0, 0]], ["opened@2", "resolved@5"]],
    ["between floor and restore neither holds nor resolves", [OUT, OUT, OUT, 80, 230, 230, 80, 230, 230, 230], ["opened@2", "resolved@9"]],
    ["a reading with no grid values counts for nothing and breaks nothing", [OUT, OUT, null, OUT, OUT], ["opened@3"]],
    ["an implausible phase is no data", [OUT, OUT, [600, 600, 600]], []],
    ["an implausible phase breaks nothing", [OUT, OUT, [600, 600, 600], OUT], ["opened@3"]],
    ["a phase that is not a number is no data", [OUT, OUT, [NaN, NaN, NaN]], []],
    ["no data between confirming readings, within the gap, opens and resolves", [OUT, null, OUT, null, OUT, UP, null, UP, null, UP], ["opened@4", "resolved@9"]],
    ["a check that fails one read in three still resolves", [OUT, OUT, OUT, UP, null, UP, UP], ["opened@2", "resolved@6"]],
    ["no data for longer than the gap resets the run", [OUT, OUT, null, null, null, null, null, OUT, OUT, OUT], ["opened@9"]],
  ])("%s", (_name, phases, expected) => {
    expect(kinds(play(gridOutage, PARAMS, readings(phases)))).toEqual(expected);
  });

  it("is a warn, and the resolve gives the outage's length", () => {
    const { transitions } = play(gridOutage, PARAMS, readings([UP, OUT, OUT, OUT, OUT, UP, UP, UP]));
    expect(transitions[0]).toMatchObject({ kind: "opened", severity: "warn", since: T0 + TICK, facts: { voltageV: 0, floorV: 50, readings: 3 } });
    // Dark from the reading at 1 to the reading at 5: four ticks.
    expect(transitions[1]).toMatchObject({
      kind: "resolved",
      at: T0 + 7 * TICK,
      facts: { voltageV: 231, restoreV: 100, durationMs: 4 * TICK },
    });
  });

  it("counts a stale value as no data", () => {
    const stale = (at: number): MonitoringReading =>
      answered(at, { grid: { l1: { value: 0, at: at - STALE_MS - 1 } } });
    const rows = [...readings([OUT, OUT]), stale(T0 + 2 * TICK)];
    expect(kinds(play(gridOutage, PARAMS, rows))).toEqual([]);
    expect(kinds(play(gridOutage, PARAMS, [...rows, ...readings([OUT], T0 + 3 * TICK)]))).toEqual(["opened@3"]);
  });

  it("judges a value against the source's read time, not the check's", () => {
    // The check's time is taken before the read finishes, and every value
    // is stamped after it but at or before the read's end.
    const late = (at: number): MonitoringReading => ({
      at,
      site: { readAt: at + 500, gateways: [], grid: { l1: { value: 0, at: at + 300 } }, battery: {}, meters: [] },
    });
    expect(kinds(play(gridOutage, PARAMS, ticks(4, (at) => late(at))))).toEqual(["opened@2"]);
  });

  it("allows a value a little after the source's read time, and no more", () => {
    const ahead = (by: number) => (at: number): MonitoringReading =>
      answered(at, { grid: { l1: { value: 0, at: at + by } } });
    expect(kinds(play(gridOutage, PARAMS, ticks(3, ahead(MAX_SKEW_MS))))).toEqual(["opened@2"]);
    expect(kinds(play(gridOutage, PARAMS, ticks(3, ahead(MAX_SKEW_MS + 1))))).toEqual([]);
  });

  it("starts counting again after a reading far in the future", () => {
    const future = readings([OUT], T0 + 1e9 * 60_000);
    const played = play(gridOutage, PARAMS, [...future, ...readings([OUT, OUT, OUT])]);
    expect(kinds(played)).toEqual(["opened@3"]);
    expect(played.state?.lastAt).toBe(T0 + 2 * TICK);
  });

  it("ignores a reading a little before the last one, and the same reading twice", () => {
    const rows = readings([OUT, OUT]);
    const played = play(gridOutage, PARAMS, [...rows, rows[1], readings([OUT], T0 + TICK - 60_000)[0]]);
    expect(played.state?.run?.count).toBe(2);
    expect(kinds(play(gridOutage, PARAMS, [...rows, rows[1], ...readings([OUT], T0 + 2 * TICK)]))).toEqual(["opened@3"]);
  });

  it("keeps an incident open across a clock reset, and resolves it with no negative length", () => {
    const opened = play(gridOutage, PARAMS, readings([OUT, OUT, OUT], T0 + 1e9 * 60_000));
    expect(kinds(opened)).toEqual(["opened@2"]);
    const after = play(gridOutage, PARAMS, readings([UP, UP, UP]), undefined, opened.state);
    expect(kinds(after)).toEqual(["resolved@2"]);
    expect(after.transitions[0].facts.durationMs).toBe(0);
  });

  it("does not combine readings across a gap in time", () => {
    const rows = [...readings([OUT, OUT]), ...readings([OUT], T0 + TICK + MAX_GAP_MS + 1)];
    expect(kinds(play(gridOutage, PARAMS, rows))).toEqual([]);
  });

  it("an unreadable backend is no data, not an outage", () => {
    expect(kinds(play(gridOutage, PARAMS, ticks(5, (at) => unreadable(at))))).toEqual([]);
  });

  it("opens again only after the quiet period", () => {
    const pattern: Phases[] = [OUT, OUT, OUT, UP, UP, UP, ...Array(20).fill(OUT)];
    expect(kinds(play(gridOutage, PARAMS, readings(pattern)))).toEqual(["opened@2", "resolved@5", "opened@20"]);
  });

  it("does not take a field from an object's prototype", () => {
    const check = gridOutage.checkParams(Object.assign(Object.create({ floorV: 50 }), { restoreV: 100, confirmations: 3, quietMinutes: 30 }));
    expect(check).toEqual({ ok: false, problems: [{ field: "floorV", problem: "missing" }] });
  });

  it("accepts its defaults, which suit any site", () => {
    expect(gridOutage.checkParams(gridOutage.defaults)).toEqual({ ok: true, params: PARAMS });
    expect(gridOutage.subjects({ gatewayEdgeIds: ["edge-a"], meterDeviceIds: ["m"] })).toEqual([{ kind: "site" }]);
  });

  it.each([
    [{ ...PARAMS, floorV: 0 }, { field: "floorV", problem: "out_of_range" }],
    [{ ...PARAMS, restoreV: 50 }, { field: "restoreV", problem: "order" }],
    [{ ...PARAMS, restoreV: 40 }, { field: "restoreV", problem: "order" }],
    [{ ...PARAMS, restoreV: 450 }, { field: "restoreV", problem: "out_of_range" }],
    [{ ...PARAMS, confirmations: 1 }, { field: "confirmations", problem: "out_of_range" }],
    [{ ...PARAMS, constructor: 1 }, { field: "constructor", problem: "unknown" }],
    [{ ...PARAMS, toString: 1 }, { field: "toString", problem: "unknown" }],
  ])("refuses a rule that cannot fire or resolve: %j", (raw, problem) => {
    const check = gridOutage.checkParams(raw);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.problems).toContainEqual(problem);
  });
});
