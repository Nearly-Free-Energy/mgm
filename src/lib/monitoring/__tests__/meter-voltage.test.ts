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
import { IncidentNoticeFacts, renderIncidentNotice } from "../incident-topic";
import { MAX_GAP_MS } from "../step";
import type { MonitoringReading } from "../types";
import { T0, TICK, meterVolts as volts, play, playMeters, unreadable } from "./helpers";

const meter = (n: number) => `88888888-8888-4888-8888-${String(n).padStart(12, "0")}`;
const PARAMS: MeterVoltageParams = { warnV: 207, criticalV: 196, restoreV: 216, confirmations: 2, quietMinutes: 10 };
const simulate = (checks: Parameters<typeof playMeters>[0], params: MeterVoltageParams = PARAMS) => playMeters(checks, params);
const LABELS = { microgridName: "Site A", timeZone: "Africa/Kampala" };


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
      // At critical it counts the meters below the critical level: meter 3 alone.
      ["escalated", "critical", 4, 1],
      ["resolved", "critical", 7, 3],
    ]);
    expect(run.summary[2].facts).toEqual({ meters: 1, voltageV: 190, levelV: 196, readings: 2 });
    expect(run.summary[3].facts).toEqual({ meters: 3, metersSilent: 0, restoreV: 216, readings: 2, durationMs: at(7) - at(0) });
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

  it("never names a healthy meter's voltage as the lowest: a counted low meter that did not read on the check opens the summary with no voltage", () => {
    const quiet = { ...PARAMS, quietMinutes: 10 };
    const pair = (one: number, two: number | undefined) => ({ [meter(1)]: one, [meter(2)]: two });
    const checks = [
      // Meter 1 is low, then back: the summary opens and resolves at check 3.
      ...[pair(200, 231), pair(200, 231), pair(231, 231), pair(231, 231)].map((v, i) => ({ reading: volts(at(i), v), covered: ids(2) })),
      // Inside the summary's quiet period meter 2 goes low and opens its own incident.
      ...[4, 5, 6, 7].map((i) => ({ reading: volts(at(i), pair(231, 200)), covered: ids(2) })),
      // The quiet period ends on a check on which meter 2 gives no reading (it read two minutes ago, so it
      // still counts) and only the healthy meter 1 reads, at 231 V.
      { reading: volts(at(8), pair(231, undefined)), covered: ids(2) },
    ];
    const run = simulate(checks, quiet);
    expect(run.summary.map((e) => [e.kind, e.check])).toEqual([
      ["opened", 1],
      ["resolved", 3],
      ["opened", 8],
    ]);
    const reopened = run.summary[2];
    expect(reopened.facts).toEqual({ meters: 1, levelV: 207, readings: 2 });
    expect(reopened.facts.voltageV).toBeUndefined();
    const mail = renderIncidentNotice({ event: "opened", severity: "warn", facts: IncidentNoticeFacts.parse(reopened.noticeFacts), labels: LABELS });
    expect(mail.body).toContain("1 meter at Site A has read below 207 V on 2 readings in a row");
    expect(mail.body).not.toContain("231");
    expect(mail.body).not.toContain("lowest voltage");
    // The summary's stored state is the open incident step decided: it holds, and resolves when meter 1 is back.
    expect(run.conditions.get("site")!.state!.open).toMatchObject({ depth: 1, severity: "warn" });
  });

  it("names at critical only a critical meter's voltage, never a warn meter's, and none when no critical meter read", () => {
    const quiet = { ...PARAMS, quietMinutes: 10 };
    const three = (a: number, b: number | undefined, c: number) => ({ [meter(1)]: a, [meter(2)]: b, [meter(3)]: c });
    const checks = [
      // Meter 1 is low, then back: the summary opens and resolves at check 3.
      ...[three(200, 231, 231), three(200, 231, 231), three(231, 231, 231), three(231, 231, 231)].map((v, i) => ({ reading: volts(at(i), v), covered: ids(3) })),
      // Inside the quiet period meter 2 goes critical and meter 3 low at warn.
      ...[4, 5, 6, 7].map((i) => ({ reading: volts(at(i), three(231, 190, 200)), covered: ids(3) })),
      // The quiet period ends on a check on which the critical meter gives no reading; the warn meter reads 200 V.
      { reading: volts(at(8), three(231, undefined, 200)), covered: ids(3) },
      // Meter 2 reads again, lower: the count at critical holds, so nothing is recorded; then meter 3 goes critical too.
      { reading: volts(at(9), three(231, 185, 200)), covered: ids(3) },
      ...[10, 11].map((i) => ({ reading: volts(at(i), three(231, 185, 192)), covered: ids(3) })),
    ];
    const run = simulate(checks, quiet);
    expect(run.summary.map((e) => [e.kind, e.severity, e.check, e.facts.meters, e.facts.voltageV])).toEqual([
      ["opened", "warn", 1, 1, 200],
      ["resolved", "warn", 3, 3, undefined],
      // Opened straight at critical: one meter below 196 V, and the warn meter's 200 V is not named.
      ["opened", "critical", 8, 1, undefined],
      // Two meters below the critical level: the lowest of the critical meters read.
      ["escalated", "critical", 11, 2, 185],
    ]);
    const opened = renderIncidentNotice({ event: "opened", severity: "critical", facts: IncidentNoticeFacts.parse(run.summary[2].noticeFacts), labels: LABELS });
    expect(opened.body).toContain("1 meter at Site A has read below 196 V on 2 readings in a row, since");
    expect(opened.body).not.toContain("200 V");
    expect(opened.body).not.toContain("lowest voltage");
    // The rise to critical, when its meter read, names its voltage; without one the sentence is left out.
    const rise = simulate(
      [three(200, 231, 200), three(200, 231, 200), three(190, 231, 200), three(190, 231, 200)].map((v, i) => ({ reading: volts(at(i), v), covered: ids(3) }))
    );
    expect(rise.summary.map((e) => [e.kind, e.severity, e.facts.meters, e.facts.voltageV])).toEqual([
      ["opened", "warn", 2, 200],
      ["escalated", "critical", 1, 190],
    ]);
    const named = renderIncidentNotice({ event: "escalated", severity: "critical", facts: IncidentNoticeFacts.parse(rise.summary[1].noticeFacts), labels: LABELS });
    expect(named.body).toContain("1 meter at Site A is below the critical level of 196 V, on 2 readings in a row. The lowest voltage read was 190 V. The low voltage began");
    const unread: Record<string, unknown> = { ...rise.summary[1].noticeFacts };
    delete unread.voltageV;
    const none = renderIncidentNotice({ event: "escalated", severity: "critical", facts: IncidentNoticeFacts.parse(unread), labels: LABELS });
    expect(none.body).toContain("1 meter at Site A is below the critical level of 196 V, on 2 readings in a row. The low voltage began");
    expect(none.body).not.toContain("voltage read");
  });

  it("never names a voltage at or above the level it names: an open meter reading back up when the summary reopens gives none", () => {
    const quiet = { ...PARAMS, quietMinutes: 10 };
    const pair = (one: number, two: number) => ({ [meter(1)]: one, [meter(2)]: two });
    // Meter 1 is low, then back: the summary opens and resolves at check 3. Inside the quiet period meter 2
    // goes low (at `low`) and opens its own incident; the quiet period ends on a check on which meter 2
    // reads `back`, its first reading at or above that level. Meter 2 is still open (its depth never
    // falls, and it waits for the restore level to be confirmed), so the summary reopens.
    const play = (low: number, back: number) =>
      simulate(
        [
          ...[pair(200, 231), pair(200, 231), pair(231, 231), pair(231, 231)].map((v, i) => ({ reading: volts(at(i), v), covered: ids(2) })),
          ...[4, 5, 6, 7].map((i) => ({ reading: volts(at(i), pair(231, low)), covered: ids(2) })),
          { reading: volts(at(8), pair(231, back)), covered: ids(2) },
        ],
        quiet
      );
    for (const [low, back, severity, levelV] of [
      // At warn, back above the restore level.
      [200, 225, "warn", 207],
      // At critical, back between the critical and warn levels.
      [190, 205, "critical", 196],
    ] as const) {
      const run = play(low, back);
      const reopened = run.summary.find((e) => e.kind === "opened" && e.check === 8)!;
      expect([reopened.severity, reopened.facts]).toEqual([severity, { meters: 1, levelV, readings: 2 }]);
      const mail = renderIncidentNotice({ event: "opened", severity, facts: IncidentNoticeFacts.parse(reopened.noticeFacts), labels: LABELS });
      expect(mail.body).toContain(`1 meter at Site A has read below ${levelV} V on 2 readings in a row`);
      expect(mail.body).not.toContain(`${back} V`);
      expect(mail.body).not.toContain("lowest voltage");
    }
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
    // The resolution counts the low meter that stopped reporting, and its mail says so, not that it is back.
    expect(run.summary[1].facts).toMatchObject({ meters: 1, metersSilent: 1 });
    const back = renderIncidentNotice({ event: "resolved", severity: "warn", facts: IncidentNoticeFacts.parse(run.summary[1].noticeFacts), labels: LABELS });
    expect(back.subject).toBe("Resolved: Site A: no meter that reports is low");
    expect(back.body).toContain("No meter at Site A that MGM can still read is low (1 meter read). 1 meter that was low stopped reporting before it recovered; its own incident stays open, and the incident's page lists it.");
    expect(back.body).not.toContain("Every meter");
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
    expect(run.summary[1].facts.metersSilent).toBe(1);
  });

  it("mails at critical the count of meters below the critical level, not of every low meter", () => {
    // Four meters low at 200 V and one at 230 V; then one of them falls to 190 V.
    const first = { ...all(4, 200), [meter(5)]: 230 };
    const run = simulate(
      [first, first, { ...first, [meter(1)]: 190 }, { ...first, [meter(1)]: 190 }].map((v, i) => ({ reading: volts(at(i), v), covered: ids(5) }))
    );
    expect(run.summary.map((e) => [e.kind, e.severity, e.check, e.facts.meters, e.facts.voltageV, e.facts.levelV])).toEqual([
      ["opened", "warn", 1, 4, 200, 207],
      ["escalated", "critical", 3, 1, 190, 196],
    ]);
    const mail = renderIncidentNotice({ event: "escalated", severity: "critical", facts: IncidentNoticeFacts.parse(run.summary[1].noticeFacts), labels: LABELS });
    expect(mail.body).toContain("1 meter at Site A is below the critical level of 196 V");
    // Opening straight at critical counts only the critical meters too.
    const low = { [meter(1)]: 190, [meter(2)]: 200, [meter(3)]: 200 };
    const straight = simulate([0, 1].map((i) => ({ reading: volts(at(i), low), covered: ids(3) })));
    expect(straight.summary.map((e) => [e.kind, e.severity, e.facts.meters, e.facts.voltageV])).toEqual([["opened", "critical", 1, 190]]);
    const opened = renderIncidentNotice({ event: "opened", severity: "critical", facts: IncidentNoticeFacts.parse(straight.summary[0].noticeFacts), labels: LABELS });
    expect(opened.body).toContain("1 meter at Site A has read below 196 V");
  });

  it("records a same-severity escalation only when the count at its level grows, not when one meter opens as another recovers", () => {
    const quiet = { ...PARAMS, quietMinutes: 5 };
    const three = (a: number, b: number, c: number) => ({ [meter(1)]: a, [meter(2)]: b, [meter(3)]: c });
    const values = [
      three(200, 200, 230),
      three(200, 200, 230),
      // Meter 1 recovers as meter 3 goes low: still two low, nothing recorded.
      three(220, 200, 200),
      three(220, 200, 200),
      // Meter 2 recovers: one low; the count falls and nothing is recorded.
      three(220, 220, 200),
      // Meter 1 goes low again, after its quiet period: two low, more than on the previous check.
      three(200, 220, 200),
      three(200, 220, 200),
      // Meter 1 goes critical: the rise in severity, counting the one critical meter.
      three(190, 220, 200),
      three(190, 220, 200),
      // Meter 2 goes low again under the critical summary: no more critical meters, nothing recorded.
      three(190, 200, 200),
      three(190, 200, 200),
    ];
    const run = simulate(values.map((v, i) => ({ reading: volts(at(i), v), covered: ids(3) })), quiet);
    expect(run.meters.filter((e) => e.kind === "opened").map((e) => [e.subjectDeviceId, e.check])).toEqual([
      [meter(1), 1],
      [meter(2), 1],
      [meter(3), 3],
      [meter(1), 6],
      [meter(2), 10],
    ]);
    expect(run.summary.map((e) => [e.kind, e.severity, e.check, e.facts.meters])).toEqual([
      ["opened", "warn", 1, 2],
      ["escalated", "warn", 6, 2],
      ["escalated", "critical", 8, 1],
    ]);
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

