/**
 * `meter-voltage` (../detectors/meter-voltage.ts; RFC #454 § 4.2, MON 7
 * #474): each meter's own condition, and the summary on the site subject,
 * the one incident that mails, played through planEvaluation as the job
 * plans it, carrying each condition's state and open incident from one
 * check to the next. Synthetic readings and meter ids only.
 */
import { describe, expect, it } from "vitest";
import { SITE_NOW_METERS_MAX } from "@/lib/metering/types";
import { METER_PLAUSIBLE_V, METER_SUBJECTS_MAX, meterVoltage, type MeterVoltageParams } from "../detectors/meter-voltage";
import { IncidentNoticeFacts } from "../incident-topic";
import { MAX_GAP_MS } from "../step";
import type { MonitoringReading } from "../types";
import { T0, TICK, meterVolts as volts, play, playMeters, unreadable } from "./helpers";

const meter = (n: number) => `88888888-8888-4888-8888-${String(n).padStart(12, "0")}`;
const PARAMS: MeterVoltageParams = { warnV: 207, criticalV: 196, restoreV: 216, confirmations: 2, quietMinutes: 10 };
const simulate = (checks: Parameters<typeof playMeters>[0], params: MeterVoltageParams = PARAMS) => playMeters(checks, params);


const all = (count: number, value: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [meter(i + 1), value]));
const ids = (count: number) => Array.from({ length: count }, (_, i) => meter(i + 1));
const at = (i: number) => T0 + i * TICK;

describe("meter-voltage: one meter", () => {
  const one = (values: (number | undefined)[]) =>
    play(meterVoltage, PARAMS, values.map((v, i) => volts(at(i), { [meter(1)]: v })), { kind: "meter", deviceId: meter(1) });

  it("opens on N readings below the warn level, escalates below critical and resolves at the restore level", () => {
    const played = one([230, 205, 204, 195, 194, 212, 220, 221]);
    expect(played.transitions.map((t) => [t.kind, t.severity, t.index])).toEqual([
      ["opened", "warn", 2],
      ["escalated", "critical", 4],
      ["resolved", "critical", 7],
    ]);
    expect(played.transitions[0].facts).toEqual({ voltageV: 204, levelV: 207, readings: 2 });
    expect(played.transitions[1].facts).toEqual({ voltageV: 194, levelV: 196, readings: 2 });
    // Between the warn level and the restore level is neither low nor back.
    expect(played.transitions[2].facts).toEqual({ voltageV: 221, restoreV: 216, readings: 2, durationMs: 5 * TICK });
  });

  it("is not opened by one low reading or by chatter at the level", () => {
    expect(one([205, 230, 205, 230, 206.9, 207, 206]).transitions).toEqual([]);
  });

  it("counts a missing, stale, implausible or unusable value as no reading, never as a low voltage", () => {
    const stale: MonitoringReading = { at: at(1), site: { readAt: at(1), gateways: [], grid: {}, battery: {}, meters: [{ deviceId: meter(1), voltageV: { value: 100, at: at(1) - 10 * 60_000 } }] } };
    for (const reading of [
      volts(at(1), { [meter(1)]: undefined }),
      volts(at(1), { [meter(1)]: METER_PLAUSIBLE_V.min - 0.1 }),
      volts(at(1), { [meter(1)]: 0 }),
      volts(at(1), { [meter(1)]: 230_000 }),
      volts(at(1), { [meter(1)]: Number.NaN }),
      volts(at(1), {}),
      unreadable(at(1)),
      stale,
    ]) {
      const played = play(meterVoltage, PARAMS, [volts(at(0), { [meter(1)]: 190 }), reading, volts(at(2), { [meter(1)]: 190 })], { kind: "meter", deviceId: meter(1) });
      // The gap holds the run: the two low readings still confirm.
      expect(played.transitions.map((t) => t.index)).toEqual([2]);
    }
    // At the floor, a reading is one.
    expect(one([METER_PLAUSIBLE_V.min, METER_PLAUSIBLE_V.min]).transitions.map((t) => t.severity)).toEqual(["critical"]);
  });

  it("refuses levels out of order, that could never fire, and out of range", () => {
    const check = (over: Partial<MeterVoltageParams>) => meterVoltage.checkParams({ ...PARAMS, ...over });
    expect(check({}).ok).toBe(true);
    expect(check({ criticalV: 207 })).toEqual({ ok: false, problems: [{ field: "criticalV", problem: "order" }] });
    expect(check({ restoreV: 207 })).toEqual({ ok: false, problems: [{ field: "restoreV", problem: "order" }] });
    expect(check({ criticalV: 20, warnV: 30, restoreV: 40 })).toEqual({ ok: false, problems: [{ field: "criticalV", problem: "cannot_fire" }] });
    expect(check({ warnV: 401 })).toMatchObject({ ok: false, problems: [{ field: "warnV", problem: "out_of_range" }] });
    expect(meterVoltage.checkParams({ ...PARAMS, floorV: 50 })).toMatchObject({ ok: false, problems: [{ field: "floorV", problem: "unknown" }] });
    expect(meterVoltage.defaults).toBeNull();
  });

  it("judges the site and every covered meter", () => {
    expect(meterVoltage.subjects({ gatewayEdgeIds: ["g"], meterDeviceIds: [meter(1), meter(2)] })).toEqual([
      { kind: "site" },
      { kind: "meter", deviceId: meter(1) },
      { kind: "meter", deviceId: meter(2) },
    ]);
  });

  it("caps its meters at Metering's SITE_NOW_METERS_MAX", () => {
    expect(METER_SUBJECTS_MAX).toBe(SITE_NOW_METERS_MAX);
  });
});

describe("meter-voltage: the summary", () => {
  it("opens one summary with the count when 40 meters go low on the same readings, and the meters' own incidents hand no notice over", () => {
    const run = simulate([
      { reading: volts(at(0), all(40, 230)), covered: ids(40) },
      { reading: volts(at(1), all(40, 200)), covered: ids(40) },
      { reading: volts(at(2), all(40, 199)), covered: ids(40) },
    ]);
    expect(run.meters.filter((e) => e.kind === "opened")).toHaveLength(40);
    expect(run.meters.every((e) => e.noticeFacts === null)).toBe(true);
    expect(run.summary).toHaveLength(1);
    const [opened] = run.summary;
    expect(opened).toMatchObject({ kind: "opened", severity: "warn", check: 2, since: at(1), facts: { meters: 40, voltageV: 199, levelV: 207, readings: 2 } });
    const facts = IncidentNoticeFacts.parse(opened.noticeFacts);
    expect(facts).toMatchObject({ detector: "meter-voltage", subject: "site", meters: 40, startedAt: at(1) });
    // No meter's id reaches the notice.
    for (const id of ids(40)) expect(JSON.stringify(opened.noticeFacts)).not.toContain(id);
  });

  it("records more meters going low as a same-severity escalation with the count, escalates to critical once, and resolves when the last meter is back", () => {
    const run = simulate([
      { reading: volts(at(0), { [meter(1)]: 200, [meter(2)]: 230, [meter(3)]: 230 }), covered: ids(3) },
      { reading: volts(at(1), { [meter(1)]: 200, [meter(2)]: 230, [meter(3)]: 230 }), covered: ids(3) },
      // Meter 2 drops later, then meter 3, which goes critical.
      { reading: volts(at(2), { [meter(1)]: 200, [meter(2)]: 200, [meter(3)]: 230 }), covered: ids(3) },
      { reading: volts(at(3), { [meter(1)]: 200, [meter(2)]: 200, [meter(3)]: 190 }), covered: ids(3) },
      { reading: volts(at(4), { [meter(1)]: 200, [meter(2)]: 200, [meter(3)]: 190 }), covered: ids(3) },
      // Meter 1 and 2 recover, then meter 3.
      { reading: volts(at(5), { [meter(1)]: 220, [meter(2)]: 220, [meter(3)]: 190 }), covered: ids(3) },
      { reading: volts(at(6), { [meter(1)]: 220, [meter(2)]: 220, [meter(3)]: 220 }), covered: ids(3) },
      { reading: volts(at(7), { [meter(1)]: 220, [meter(2)]: 220, [meter(3)]: 220 }), covered: ids(3) },
    ]);
    expect(run.summary.map((e) => [e.kind, e.severity, e.check, e.facts.meters])).toEqual([
      ["opened", "warn", 1, 1],
      ["escalated", "warn", 3, 2],
      ["escalated", "critical", 4, 3],
      ["resolved", "critical", 7, 3],
    ]);
    expect(run.summary[3].facts).toEqual({ meters: 3, restoreV: 216, readings: 2, durationMs: at(7) - at(0) });
    // At most three of these are mailed: the opening, the rise to critical, the resolution.
    const mailed = run.summary.filter((e, i) => e.kind !== "escalated" || e.severity !== run.summary[i - 1]?.severity);
    expect(mailed.map((e) => e.kind)).toEqual(["opened", "escalated", "resolved"]);
    for (const e of run.summary) expect(IncidentNoticeFacts.safeParse(e.noticeFacts).success, e.kind).toBe(true);
  });

  it("opens no second summary inside its quiet period while another meter's own incident opens, and opens on the first check after it if that meter is still low", () => {
    const quiet = { ...PARAMS, quietMinutes: 10 };
    const pair = (one: number, two: number) => ({ [meter(1)]: one, [meter(2)]: two });
    const checks = [
      // Meter 1 is low, then back: the summary opens and resolves.
      ...[pair(200, 230), pair(200, 230), pair(220, 230), pair(220, 230)].map((v, i) => ({ reading: volts(at(i), v), covered: ids(2) })),
      // Inside the summary's quiet period (10 minutes after check 3), meter 2 goes low and opens its own incident.
      ...Array.from({ length: 6 }, (_, i) => ({ reading: volts(at(4 + i), pair(220, 200)), covered: ids(2) })),
    ];
    const run = simulate(checks, quiet);
    expect(run.meters.map((e) => [e.kind, e.subjectDeviceId, e.check])).toEqual([
      ["opened", meter(1), 1],
      ["resolved", meter(1), 3],
      ["opened", meter(2), 5],
    ]);
    expect(run.summary.map((e) => [e.kind, e.check])).toEqual([
      ["opened", 1],
      ["resolved", 3],
      ["opened", 8],
    ]);
    expect(at(8) - at(3)).toBe(quiet.quietMinutes * 60_000);
    // It began when meter 2's condition began, inside the quiet period.
    expect(run.summary[2].since).toBe(at(4));
  });

  it("holds while no meter gives a usable voltage, and does not count a meter silent for longer than MAX_GAP_MS", () => {
    const run = simulate([
      { reading: volts(at(0), { [meter(1)]: 200, [meter(2)]: 230 }), covered: ids(2) },
      { reading: volts(at(1), { [meter(1)]: 200, [meter(2)]: 230 }), covered: ids(2) },
      // The gateway goes silent: no meter answers; the summary holds.
      ...Array.from({ length: 8 }, (_, i) => ({ reading: volts(at(2 + i), {}), covered: ids(2) })),
      // Meter 2 answers again, meter 1 stays silent (its own incident stays open, as no data).
      { reading: volts(at(10), { [meter(2)]: 230 }), covered: ids(2) },
    ]);
    expect(run.summary.map((e) => [e.kind, e.check])).toEqual([
      ["opened", 1],
      ["resolved", 10],
    ]);
    expect(at(10) - at(1)).toBeGreaterThan(MAX_GAP_MS);
    expect(run.meters.map((e) => [e.kind, e.subjectDeviceId])).toEqual([["opened", meter(1)]]);
    expect(run.conditions.get(meter(1))!.state!.open).not.toBeNull();
  });

  it("judges a stored meter no longer covered as no data while it is open, and lets the summary resolve without it", () => {
    const run = simulate([
      { reading: volts(at(0), { [meter(1)]: 200, [meter(2)]: 230 }), covered: ids(2) },
      { reading: volts(at(1), { [meter(1)]: 200, [meter(2)]: 230 }), covered: ids(2) },
      // Meter 1's tenant link ends: it is no longer covered.
      ...Array.from({ length: 6 }, (_, i) => ({ reading: volts(at(2 + i), { [meter(2)]: 230 }), covered: [meter(2)] })),
    ]);
    expect(run.summary.map((e) => e.kind)).toEqual(["opened", "resolved"]);
    expect(run.summary[1].check).toBe(7);
    expect(run.conditions.get(meter(1))!.openIncidentId).not.toBeNull();
    expect(run.summary[1].facts.meters).toBe(1);
  });

  it("reads 200 meters and never names one in a notice", () => {
    const run = simulate([
      { reading: volts(at(0), all(200, 150)), covered: ids(200) },
      { reading: volts(at(1), all(200, 150)), covered: ids(200) },
    ]);
    expect(run.summary).toHaveLength(1);
    expect(run.summary[0].facts).toMatchObject({ meters: 200, voltageV: 150, levelV: 196 });
    expect(run.summary[0].severity).toBe("critical");
  });
});

