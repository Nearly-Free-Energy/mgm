/**
 * planEvaluation (../evaluate.ts): which detectors run on a microgrid, on
 * which params and subjects, and what each transition names (RFC #454 § 4.4,
 * § 5.1, § 5.3). Synthetic readings only.
 */
import { describe, expect, it } from "vitest";
import { planEvaluation, type EvaluationInput, type StoredCondition } from "../evaluate";
import { BUNDLED_DETECTORS } from "../registry";
import type { Detector, DetectorState } from "../types";
import { IncidentNoticeFacts } from "../incident-topic";
import { T0, TICK, answered, unreadable } from "./helpers";

const MG = "11111111-1111-4111-8111-111111111111";
const EDGE = "22222222-2222-4222-8222-222222222222";
const OTHER_EDGE = "33333333-3333-4333-8333-333333333333";
const DETECTORS = Object.values(BUNDLED_DETECTORS) as Detector<unknown>[];

let ids = 0;
const input = (over: Partial<EvaluationInput> = {}): EvaluationInput => ({
  microgridId: MG,
  reading: unreadable(T0),
  gatewayEdgeIds: [EDGE],
  conditions: [],
  rules: [],
  detectors: DETECTORS,
  newIncidentId: () => `44444444-4444-4444-8444-${String(++ids).padStart(12, "0")}`,
  ...over,
});

const condition = (over: Partial<StoredCondition>): StoredCondition => ({
  detector: "gateway-offline",
  subjectEdgeId: null,
  subjectDeviceId: null,
  state: null,
  readEvaluatedAt: "2026-01-05T09:00:00.123456+00:00",
  openIncidentId: null,
  ...over,
});

/** A state two readings into an outage of the backend, one short of opening on the defaults. */
const twoDown: DetectorState = {
  open: null,
  run: { toward: "open", count: 2, depth: 1, since: T0 },
  lastAt: T0 + TICK,
  lastUsableAt: T0 + TICK,
  resolvedAt: null,
};

describe("planEvaluation", () => {
  it("runs the detectors with defaults on them, and leaves out those with no levels, a disabled rule or refused params", () => {
    const plan = planEvaluation(
      input({
        rules: [{ detector: "grid-outage", enabled: false, params: { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 } }],
      })
    );
    expect(plan.skipped).toEqual([
      { detector: "battery-charge", reason: "no_levels" },
      { detector: "battery-voltage", reason: "no_levels" },
      { detector: "grid-outage", reason: "disabled" },
    ]);
    expect(plan.evaluations.map((e) => [e.detector, e.subjectEdgeId])).toEqual([
      ["gateway-offline", null],
      ["gateway-offline", EDGE],
    ]);
    const refused = planEvaluation(input({ rules: [{ detector: "gateway-offline", enabled: true, params: { confirmations: 1, quietMinutes: 30 } }] }));
    expect(refused.skipped).toContainEqual({ detector: "gateway-offline", reason: "params_invalid" });
  });

  it("runs a rule's own params in place of the defaults", () => {
    const plan = planEvaluation(
      input({
        conditions: [condition({ state: { ...twoDown, run: { ...twoDown.run!, count: 1 } } })],
        reading: unreadable(T0 + 2 * TICK),
        rules: [{ detector: "gateway-offline", enabled: true, params: { confirmations: 2, quietMinutes: 30 } }],
      })
    );
    const site = plan.evaluations.find((e) => e.detector === "gateway-offline" && e.subjectEdgeId === null)!;
    expect(site.transition?.kind).toBe("opened");
  });

  it("hands back each stored row's evaluation time, and gives an opening a new incident and its notice's facts", () => {
    const plan = planEvaluation(input({ reading: unreadable(T0 + 2 * TICK), conditions: [condition({ state: twoDown })] }));
    const site = plan.evaluations.find((e) => e.detector === "gateway-offline" && e.subjectEdgeId === null)!;
    expect(site.readEvaluatedAt).toBe("2026-01-05T09:00:00.123456+00:00");
    expect(site.transition).toMatchObject({ kind: "opened", severity: "critical", at: T0 + 2 * TICK, since: T0 });
    const facts = IncidentNoticeFacts.parse(site.transition!.noticeFacts);
    expect(facts).toEqual({
      microgridId: MG,
      incidentId: site.transition!.incidentId,
      detector: "gateway-offline",
      subject: "site",
      startedAt: T0,
      at: T0 + 2 * TICK,
      readings: 3,
    });
    // A row never stored is handed back as none.
    const gateway = plan.evaluations.find((e) => e.subjectEdgeId === EDGE)!;
    expect(gateway.readEvaluatedAt).toBeNull();
    // A backend outage is no gateway's reading.
    expect(gateway.transition).toBeNull();
  });

  it("names the condition's open incident on a resolution, with when the condition began", () => {
    const open: DetectorState = {
      open: { depth: 1, severity: "critical", openedAt: T0 + 2 * TICK, since: T0 },
      run: { toward: "resolve", count: 2, depth: 0, since: T0 + 3 * TICK },
      lastAt: T0 + 4 * TICK,
      lastUsableAt: T0 + 4 * TICK,
      resolvedAt: null,
    };
    const incident = "55555555-5555-4555-8555-555555555555";
    const plan = planEvaluation(
      input({ reading: answered(T0 + 5 * TICK), conditions: [condition({ state: open, openIncidentId: incident })] })
    );
    const site = plan.evaluations.find((e) => e.subjectEdgeId === null && e.detector === "gateway-offline")!;
    expect(site.transition).toMatchObject({ kind: "resolved", incidentId: incident });
    expect(IncidentNoticeFacts.parse(site.transition!.noticeFacts)).toMatchObject({
      incidentId: incident,
      startedAt: T0,
      durationMs: 3 * TICK,
    });
  });

  it("leaves out a resolution whose condition has no open incident stored, and still writes the state", () => {
    const open: DetectorState = {
      open: { depth: 1, severity: "critical", openedAt: T0, since: T0 },
      run: { toward: "resolve", count: 2, depth: 0, since: T0 + TICK },
      lastAt: T0 + 2 * TICK,
      lastUsableAt: T0 + 2 * TICK,
      resolvedAt: null,
    };
    const plan = planEvaluation(input({ reading: answered(T0 + 3 * TICK), conditions: [condition({ state: open })] }));
    const site = plan.evaluations.find((e) => e.subjectEdgeId === null && e.detector === "gateway-offline")!;
    expect(site.transition).toBeNull();
    expect(site.state.open).toBeNull();
  });

  it("judges a gateway a state row is stored for, though the source no longer covers it, and no device subject", () => {
    const plan = planEvaluation(
      input({
        gatewayEdgeIds: [],
        conditions: [
          condition({ subjectEdgeId: OTHER_EDGE }),
          condition({ subjectDeviceId: "66666666-6666-4666-8666-666666666666" }),
        ],
      })
    );
    expect(plan.evaluations.filter((e) => e.detector === "gateway-offline").map((e) => e.subjectEdgeId)).toEqual([null, OTHER_EDGE]);
    expect(plan.evaluations.some((e) => e.subjectDeviceId !== null)).toBe(false);
  });

  it("is the same plan for the same inputs", () => {
    const a = planEvaluation({ ...input(), newIncidentId: () => "77777777-7777-4777-8777-777777777777" });
    const b = planEvaluation({ ...input(), newIncidentId: () => "77777777-7777-4777-8777-777777777777" });
    expect(a).toEqual(b);
  });
});
