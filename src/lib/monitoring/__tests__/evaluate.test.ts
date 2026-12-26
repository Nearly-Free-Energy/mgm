/**
 * planEvaluation (../evaluate.ts): which detectors run on a microgrid, on
 * which params and subjects, and what each transition names (RFC #454 § 4.4,
 * § 5.1, § 5.3). Synthetic readings only.
 */
import { describe, expect, it } from "vitest";
import { APPLY_EVALUATIONS_MAX, planEvaluation, type EvaluationInput, type StoredCondition } from "../evaluate";
import { EMPTY_STATE } from "../step";
import { BUNDLED_DETECTORS } from "../registry";
import type { Detector, DetectorResult, DetectorState } from "../types";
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
  meterDeviceIds: [],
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
      { detector: "meter-voltage", reason: "no_levels" },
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

  it("judges a gateway a state row is stored for, though the source no longer covers it, and no meter with nothing open (#474)", () => {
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

  describe("meter subjects (MON 7, #474)", () => {
    const METER = (n: number) => `88888888-8888-4888-8888-${String(n).padStart(12, "0")}`;
    const opened = { open: { depth: 1, severity: "warn" as const, openedAt: T0, since: T0 }, run: null, lastAt: T0, lastUsableAt: T0, resolvedAt: null };
    /**
     * A detector over meters: each meter whose id ends in an odd number opens
     * at once, every other recovers at once; the site summarizes, opening
     * while any meter is open. Synthetic, so the plan is tested apart from
     * meter-voltage's own rules.
     */
    const odd = (id: string) => Number(id.slice(-1)) % 2 === 1;
    const summarized: { meters: unknown[] }[] = [];
    const metersDetector: Detector<unknown> = {
      name: "meters-test",
      defaults: {},
      checkParams: (raw) => ({ ok: true, params: raw }),
      subjects: ({ meterDeviceIds }) => [{ kind: "site" }, ...meterDeviceIds.map((deviceId) => ({ kind: "meter" as const, deviceId }))],
      evaluate({ subject, state, reading }): DetectorResult {
        if (subject.kind !== "meter") return { state: state ?? EMPTY_STATE, transition: null };
        const was = state ?? EMPTY_STATE;
        if (odd(subject.deviceId) && !was.open) {
          return {
            state: { ...was, open: { depth: 1, severity: "warn", openedAt: reading.at, since: reading.at }, lastAt: reading.at, lastUsableAt: reading.at },
            transition: { kind: "opened", severity: "warn", at: reading.at, since: reading.at, facts: { readings: 2 } },
          };
        }
        if (!odd(subject.deviceId) && was.open) {
          return {
            state: { ...was, open: null, resolvedAt: reading.at, lastAt: reading.at },
            transition: { kind: "resolved", severity: was.open.severity, at: reading.at, since: reading.at, facts: { readings: 2, durationMs: 0 } },
          };
        }
        return { state: { ...was, lastAt: reading.at }, transition: null };
      },
      summarize({ reading, state, meters }) {
        summarized.push({ meters: meters.map((m) => [m.deviceId, Boolean(m.state.open), m.transition?.kind ?? null]) });
        const was = state ?? EMPTY_STATE;
        const anyOpen = meters.some((m) => m.state.open);
        if (anyOpen && !was.open) {
          return {
            state: { ...was, open: { depth: 1, severity: "warn", openedAt: reading.at, since: reading.at }, lastAt: reading.at },
            transition: { kind: "opened", severity: "warn", at: reading.at, since: reading.at, facts: { readings: 2 } },
          };
        }
        return { state: { ...was, lastAt: reading.at }, transition: null };
      },
    };
    const meterInput = (over: Partial<EvaluationInput> = {}) =>
      input({ detectors: [metersDetector], rules: [], gatewayEdgeIds: [], ...over });

    it("names each meter by its device, plans its transitions with no notice, and hands the summary's over", () => {
      summarized.length = 0;
      const stillOpen = "99999999-9999-4999-8999-999999999999";
      const plan = planEvaluation(
        meterInput({
          meterDeviceIds: [METER(1), METER(2)],
          conditions: [condition({ detector: "meters-test", subjectDeviceId: METER(2), state: opened, openIncidentId: stillOpen })],
        })
      );
      expect(plan.evaluations.map((e) => [e.subjectEdgeId, e.subjectDeviceId, e.transition?.kind ?? null])).toEqual([
        [null, null, "opened"],
        [null, METER(1), "opened"],
        [null, METER(2), "resolved"],
      ]);
      const [site, one, two] = plan.evaluations;
      expect(one.transition!.noticeFacts).toBeNull();
      expect(two.transition).toMatchObject({ incidentId: stillOpen, noticeFacts: null });
      expect(two.readEvaluatedAt).toBe("2026-01-05T09:00:00.123456+00:00");
      expect(site.transition!.noticeFacts).toMatchObject({ detector: "meters-test", subject: "site" });
      // The summary sees each meter after this reading, with its transition.
      expect(summarized).toEqual([{ meters: [[METER(1), true, "opened"], [METER(2), false, "resolved"]] }]);
      expect(plan.metersLeftOut).toBe(0);
    });

    it("carries a meter the read no longer covers only while its condition has an open incident", () => {
      const plan = planEvaluation(
        meterInput({
          meterDeviceIds: [],
          conditions: [
            condition({ detector: "meters-test", subjectDeviceId: METER(3), state: opened, openIncidentId: "99999999-9999-4999-8999-999999999993" }),
            condition({ detector: "meters-test", subjectDeviceId: METER(4), state: { ...EMPTY_STATE, lastAt: T0, resolvedAt: T0 } }),
            condition({ detector: "meters-test", subjectDeviceId: METER(6), state: null }),
          ],
        })
      );
      expect(plan.evaluations.map((e) => e.subjectDeviceId)).toEqual([null, METER(3)]);
    });

    it("fits 200 covered meters beside 60 stale rows with nothing open, and every other subject", () => {
      const covered = Array.from({ length: 200 }, (_, i) => METER(1000 + i));
      const stale = Array.from({ length: 60 }, (_, i) => condition({ detector: "meters-test", subjectDeviceId: METER(5000 + i), state: { ...EMPTY_STATE, lastAt: T0 } }));
      const plan = planEvaluation(
        input({
          detectors: [...DETECTORS, metersDetector],
          gatewayEdgeIds: [EDGE, OTHER_EDGE],
          meterDeviceIds: covered,
          conditions: stale,
        })
      );
      expect(plan.metersLeftOut).toBe(0);
      expect(plan.evaluations.filter((e) => e.subjectDeviceId !== null).map((e) => e.subjectDeviceId)).toEqual(covered);
      expect(plan.evaluations.length).toBeLessThanOrEqual(APPLY_EVALUATIONS_MAX);
    });

    it("never leaves out a subject that is not a meter when the meters outgrow the cap, and keeps the open meters first", () => {
      const covered = Array.from({ length: 200 }, (_, i) => METER(1000 + i));
      // 60 meters no longer covered whose conditions are still open.
      const stale = Array.from({ length: 60 }, (_, i) =>
        condition({ detector: "meters-test", subjectDeviceId: METER(5000 + i), state: opened, openIncidentId: `99999999-9999-4999-8999-${String(5000 + i).padStart(12, "0")}` })
      );
      const plan = planEvaluation(
        input({
          detectors: [...DETECTORS, metersDetector],
          gatewayEdgeIds: [EDGE, OTHER_EDGE],
          meterDeviceIds: covered,
          conditions: stale,
        })
      );
      const notMeters = plan.evaluations.filter((e) => e.subjectDeviceId === null);
      // gateway-offline's site and two gateways, grid-outage's site, the summary's site.
      expect(notMeters.map((e) => [e.detector, e.subjectEdgeId])).toEqual([
        ["gateway-offline", null],
        ["gateway-offline", EDGE],
        ["gateway-offline", OTHER_EDGE],
        ["grid-outage", null],
        ["meters-test", null],
      ]);
      expect(plan.evaluations).toHaveLength(APPLY_EVALUATIONS_MAX);
      expect(plan.metersLeftOut).toBe(200 + 60 - (APPLY_EVALUATIONS_MAX - 5));
      const judged = new Set(plan.evaluations.map((e) => e.subjectDeviceId));
      for (const row of stale) expect(judged.has(row.subjectDeviceId)).toBe(true);
    });
  });

  it("is the same plan for the same inputs", () => {
    const a = planEvaluation({ ...input(), newIncidentId: () => "77777777-7777-4777-8777-777777777777" });
    const b = planEvaluation({ ...input(), newIncidentId: () => "77777777-7777-4777-8777-777777777777" });
    expect(a).toEqual(b);
  });
});
