import { describe, expect, it } from "vitest";
import { gatewayOffline, type GatewayOfflineParams } from "../detectors/gateway-offline";
import { MAX_GAP_MS, STALE_MS } from "../step";
import type { MonitoringReading, Subject } from "../types";
import { T0, TICK, answered, kinds, play, unreadable } from "./helpers";

const PARAMS: GatewayOfflineParams = { confirmations: 3, quietMinutes: 30 };
const GW: Subject = { kind: "gateway", edgeId: "edge-a" };

/** `+` online, `-` offline, `x` backend unreadable, `?` gateway left out of the answer, `s` stale state. */
function readings(pattern: string, from = T0): MonitoringReading[] {
  return [...pattern].map((c, i) => {
    const at = from + i * TICK;
    if (c === "x") return unreadable(at);
    if (c === "?") return answered(at, { gateways: [] });
    const state = c === "-" ? "offline" : "online";
    const stamp = c === "s" ? at - STALE_MS - 1 : at;
    return answered(at, { gateways: [{ edgeId: "edge-a", state, at: stamp }] });
  });
}

describe("gateway-offline: a gateway", () => {
  it.each([
    ["a single offline reading", "-++++", []],
    ["chatter around the confirmation count", "--+--+--+", []],
    ["three in a row opens; three healthy resolve", "---+++", ["opened@2", "resolved@5"]],
    ["a start with the gateway already offline opens only on the third", "---", ["opened@2"]],
    ["a gateway the answer leaves out is no data", "--?", []],
    ["a gateway the answer leaves out breaks no run", "--?-", ["opened@3"]],
    ["a stale state is no data", "--s", []],
    ["a stale state breaks no run", "--s-", ["opened@3"]],
    ["two healthy readings do not resolve", "---++-++", ["opened@2"]],
  ])("%s", (_name, pattern, expected) => {
    expect(kinds(play(gatewayOffline, PARAMS, readings(pattern), GW))).toEqual(expected);
  });

  it("is critical, and the resolve gives how long it was offline", () => {
    const { transitions } = play(gatewayOffline, PARAMS, readings("---+++"), GW);
    expect(transitions[0]).toMatchObject({ kind: "opened", severity: "critical", at: T0 + 2 * TICK, since: T0 });
    expect(transitions[1]).toMatchObject({
      kind: "resolved",
      severity: "critical",
      since: T0 + 3 * TICK,
      facts: { readings: 3, durationMs: 3 * TICK },
    });
  });

  it("does not combine readings across a gap in time", () => {
    const before = readings("--");
    const after = readings("-", T0 + TICK + MAX_GAP_MS + 1);
    expect(kinds(play(gatewayOffline, PARAMS, [...before, ...after], GW))).toEqual([]);
  });

  it("judges the backend first: its outage is no data for the gateway", () => {
    // The gateway was offline once, then the backend went down for long
    // enough to open its own incident, then the gateway is offline once more:
    // two offline readings, so nothing opens for the gateway.
    const pattern = "-xxxx-";
    expect(kinds(play(gatewayOffline, PARAMS, readings(pattern), GW))).toEqual([]);
    expect(kinds(play(gatewayOffline, PARAMS, readings(pattern), { kind: "site" }))).toEqual(["opened@3"]);
    expect(kinds(play(gatewayOffline, PARAMS, readings("xxxxxx"), GW))).toEqual([]);
  });

  it("keeps an open gateway incident open through a backend outage", () => {
    const played = play(gatewayOffline, PARAMS, readings("---xxx+++"), GW);
    expect(kinds(played)).toEqual(["opened@2", "resolved@8"]);
  });

  it("opens again only after the quiet period", () => {
    const quietTicks = (PARAMS.quietMinutes * 60_000) / TICK; // 15
    // Opens at 2, resolves at 5, offline again from 6: the run is confirmed
    // at 8 but the quiet period runs to 5 + 15 = 20.
    const pattern = "---+++" + "-".repeat(20);
    const { transitions } = play(gatewayOffline, PARAMS, readings(pattern), GW);
    expect(transitions.map((t) => `${t.kind}@${t.index}`)).toEqual(["opened@2", "resolved@5", `opened@${5 + quietTicks}`]);
  });

  it("changes nothing for a reading at or before the last one", () => {
    const first = play(gatewayOffline, PARAMS, readings("--"), GW);
    const again = gatewayOffline.evaluate({ reading: readings("--")[1], subject: GW, state: first.state, params: PARAMS });
    expect(again).toEqual({ state: first.state, transition: null });
  });
});

describe("gateway-offline: the backend", () => {
  it("opens on three unreadable checks and resolves on three readable ones", () => {
    const played = play(gatewayOffline, PARAMS, readings("xx+xxx+++"), { kind: "site" });
    expect(kinds(played)).toEqual(["opened@5", "resolved@8"]);
  });

  it("does not count a gateway's state toward the backend's", () => {
    expect(kinds(play(gatewayOffline, PARAMS, readings("------"), { kind: "site" }))).toEqual([]);
  });
});

describe("gateway-offline: subjects and parameters", () => {
  it("judges the site and each stored gateway", () => {
    expect(gatewayOffline.subjects({ gatewayEdgeIds: ["a", "b"], meterDeviceIds: ["m"] })).toEqual([
      { kind: "site" },
      { kind: "gateway", edgeId: "a" },
      { kind: "gateway", edgeId: "b" },
    ]);
  });

  it("accepts its defaults", () => {
    expect(gatewayOffline.checkParams(gatewayOffline.defaults)).toEqual({ ok: true, params: PARAMS });
  });

  it.each([
    [{ confirmations: 1, quietMinutes: 30 }, { field: "confirmations", problem: "out_of_range" }],
    [{ confirmations: 11, quietMinutes: 30 }, { field: "confirmations", problem: "out_of_range" }],
    [{ confirmations: 2.5, quietMinutes: 30 }, { field: "confirmations", problem: "not_a_number" }],
    [{ confirmations: 3, quietMinutes: 0 }, { field: "quietMinutes", problem: "out_of_range" }],
    [{ confirmations: 3 }, { field: "quietMinutes", problem: "missing" }],
    [{ confirmations: 3, quietMinutes: 30, extra: 1 }, { field: "extra", problem: "unknown" }],
    [{ confirmations: "3", quietMinutes: 30 }, { field: "confirmations", problem: "not_a_number" }],
  ])("refuses %j", (raw, problem) => {
    const check = gatewayOffline.checkParams(raw);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.problems).toContainEqual(problem);
  });

  it("refuses something that is not an object", () => {
    expect(gatewayOffline.checkParams([3, 30]).ok).toBe(false);
    expect(gatewayOffline.checkParams(null).ok).toBe(false);
  });
});
