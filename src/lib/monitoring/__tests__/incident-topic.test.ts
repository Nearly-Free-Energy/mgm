/**
 * The monitoring.incident topic (../incident-topic.ts; RFC #454 § 4.6):
 * registered on the runtime root, its closed shapes, and its fixed copy.
 */
import { afterEach, describe, expect, it } from "vitest";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { NoticeTopicRegistry } from "@/lib/notifying/topics";
import {
  IncidentNoticeFacts,
  IncidentNoticeLabels,
  formatDuration,
  formatInstant,
  monitoringIncidentTopic,
  renderIncidentNotice,
  type IncidentNoticeFacts as Facts,
} from "../incident-topic";
import { batteryCharge } from "../detectors/battery-charge";
import { batteryVoltage } from "../detectors/battery-voltage";
import { gatewayOffline } from "../detectors/gateway-offline";
import { gridOutage } from "../detectors/grid-outage";
import { T0, TICK, answered, play, ticks, unreadable } from "./helpers";

const MG = "11111111-1111-4111-8111-111111111111";
const INCIDENT = "22222222-2222-4222-8222-222222222222";
const LABELS = { microgridName: "Kasana East", timeZone: "Africa/Kampala" };

const base: Facts = {
  microgridId: MG,
  incidentId: INCIDENT,
  detector: "grid-outage",
  subject: "site",
  startedAt: Date.UTC(2026, 11, 9, 11, 0),
  at: Date.UTC(2026, 11, 9, 11, 4),
  readings: 3,
  voltageV: 12.4,
  floorV: 50,
};

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("monitoring.incident", () => {
  it("is registered on the runtime root, for staff, by Monitoring", async () => {
    const topic = (await getMgmRuntime()).noticeTopics.get("monitoring.incident");
    expect(topic).toBe(monitoringIncidentTopic);
    expect(topic).toMatchObject({ plugin: "monitoring", audience: "staff", events: ["opened", "escalated", "resolved"], title: "Site incidents" });
    // The registry's own checks accept it.
    expect(() => new NoticeTopicRegistry().register(monitoringIncidentTopic)).not.toThrow();
  });

  it("holds facts to a closed shape of numbers and codes", () => {
    expect(IncidentNoticeFacts.safeParse(base).success).toBe(true);
    for (const bad of [
      { ...base, note: "the inverter said hello" },
      { ...base, detector: "no-such-detector" },
      { ...base, packV: 0 },
      { ...base, packV: 1501 },
      { ...base, levelV: 1 },
      { ...base, subject: "device" },
      { ...base, socPct: 101 },
      { ...base, levelPct: 40.5 },
      { ...base, restorePct: 1 },
      { ...base, readings: 0 },
      { ...base, voltageV: 501 },
      { ...base, incidentId: "not-an-id" },
      { ...base, at: 1.5 },
    ]) {
      expect(IncidentNoticeFacts.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(IncidentNoticeLabels.safeParse(LABELS).success).toBe(true);
    expect(IncidentNoticeLabels.safeParse({ ...LABELS, meterName: "Unit 4" }).success).toBe(false);
    expect(IncidentNoticeLabels.safeParse({ ...LABELS, microgridName: " " }).success).toBe(false);
  });

  it("parses the facts of every transition the database's detectors produce", () => {
    const grid = (volts: number) => (at: number) => answered(at, { grid: { l1: { value: volts, at } } });
    const soc = (pct: number) => (at: number) => answered(at, { battery: { socPct: { value: pct, at } } });
    const drain = [55, 35, 25, 15, 70].flatMap((pct, i) => ticks(3, soc(pct), T0 + i * 3 * TICK));
    const charge = play(batteryCharge, { levelsPct: [60, 40, 30], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 3, quietMinutes: 5 }, drain);
    expect(charge.transitions.map((t) => t.kind)).toEqual(["opened", "escalated", "escalated", "escalated", "resolved"]);
    for (const t of charge.transitions) {
      const facts = { ...t.facts, microgridId: MG, incidentId: INCIDENT, detector: "battery-charge", subject: "site", startedAt: T0, at: t.at };
      expect(IncidentNoticeFacts.safeParse(facts).success, `battery-charge ${t.kind}`).toBe(true);
    }
    const pack = (volts: number, direction: "charging" | "discharging" | "idle") => (at: number) =>
      answered(at, { battery: { voltageV: { value: volts, at }, powerW: { value: direction === "charging" ? -500 : direction === "idle" ? 0 : 500, at, direction } } });
    const sag = [pack(47.5, "idle"), pack(45.25, "discharging"), pack(52.75, "charging")].flatMap((frame, i) => ticks(3, frame, T0 + i * 3 * TICK));
    const voltage = play(batteryVoltage, { warnV: 48, criticalV: 46, cutoffV: 44, confirmations: 3, quietMinutes: 5 }, sag);
    expect(voltage.transitions.map((t) => t.kind)).toEqual(["opened", "escalated", "resolved"]);
    for (const t of voltage.transitions) {
      const facts = { ...t.facts, microgridId: MG, incidentId: INCIDENT, detector: "battery-voltage", subject: "site", startedAt: T0, at: t.at };
      expect(IncidentNoticeFacts.safeParse(facts).success, `battery-voltage ${t.kind}`).toBe(true);
    }
    const played = [
      { detector: "grid-outage" as const, ...play(gridOutage, gridOutage.defaults!, [...ticks(3, grid(0)), ...ticks(3, grid(230), T0 + 3 * TICK)]) },
      { detector: "gateway-offline" as const, ...play(gatewayOffline, gatewayOffline.defaults!, [...ticks(3, unreadable), ...ticks(3, (at) => answered(at), T0 + 3 * TICK)]) },
    ];
    for (const { detector, transitions } of played) {
      expect(transitions.map((t) => t.kind), detector).toEqual(["opened", "resolved"]);
      for (const t of transitions) {
        const facts = { ...t.facts, microgridId: MG, incidentId: INCIDENT, detector, subject: "site", startedAt: T0, at: t.at };
        expect(IncidentNoticeFacts.safeParse(facts).success, `${detector} ${t.kind}`).toBe(true);
      }
    }
  });

  it("renders fixed copy: the microgrid, the condition, its level and threshold, the times in the microgrid's zone, and the incident's page", () => {
    const opened = renderIncidentNotice({ event: "opened", severity: "warn", facts: base, labels: LABELS });
    expect(opened).toEqual({
      subject: "Warning: Kasana East: the grid is down",
      body:
        "Every grid phase MGM can read at Kasana East has been below 50 V on 3 readings in a row, since 9 Dec 2026, 14:00 (Africa/Kampala). The highest phase read was 12 V. The site is running without the grid.\n\nConfirmed at 9 Dec 2026, 14:04 (Africa/Kampala).",
      linkPath: `/microgrids/${MG}/incidents/${INCIDENT}`,
    });
    const resolved = renderIncidentNotice({
      event: "resolved",
      severity: "warn",
      facts: { ...base, floorV: undefined, restoreV: 100, voltageV: 231, durationMs: 95 * 60_000, at: Date.UTC(2026, 11, 9, 12, 41) },
      labels: LABELS,
    });
    expect(resolved.subject).toBe("Resolved: Kasana East: the grid is back");
    expect(resolved.body).toContain("back at 231 V, at or above 100 V");
    expect(resolved.body).toContain("It lasted about 1 hour 35 minutes, from 9 Dec 2026, 14:00 (Africa/Kampala).");
  });

  it("names the condition by detector and subject, and never a gateway", () => {
    const backend = renderIncidentNotice({
      event: "opened",
      severity: "critical",
      facts: { ...base, detector: "gateway-offline", voltageV: undefined, floorV: undefined },
      labels: LABELS,
    });
    expect(backend.subject).toBe("Critical: Kasana East: MGM cannot read the metering backend");
    const gateway = renderIncidentNotice({
      event: "opened",
      severity: "critical",
      facts: { ...base, detector: "gateway-offline", subject: "gateway", voltageV: undefined, floorV: undefined },
      labels: LABELS,
    });
    expect(gateway.subject).toBe("Critical: Kasana East: a gateway is offline");
    const escalated = renderIncidentNotice({ event: "escalated", severity: "critical", facts: base, labels: LABELS });
    expect(escalated.subject).toBe("Critical: Kasana East: the grid outage is worse");
    expect(escalated.body.startsWith("The grid outage at Kasana East has got worse")).toBe(true);
    for (const notice of [backend, gateway, escalated]) {
      expect(notice.body).not.toMatch(/https?:\/\//);
      expect(notice.linkPath).toBe(`/microgrids/${MG}/incidents/${INCIDENT}`);
    }
  });

  it("says a low battery charge, its reserve and its recovery in its own words, with the levels and the charge read", () => {
    const charge: Facts = { microgridId: MG, incidentId: INCIDENT, detector: "battery-charge", subject: "site", startedAt: base.startedAt, at: base.at, readings: 3 };
    const opened = renderIncidentNotice({ event: "opened", severity: "warn", facts: { ...charge, socPct: 58.6, levelPct: 60 }, labels: LABELS });
    expect(opened.subject).toBe("Warning: Kasana East: the battery charge is low");
    expect(opened.body).toContain("at or under 60% charge on 3 readings in a row, since 9 Dec 2026, 14:00 (Africa/Kampala). The last charge read was 59%.");
    // The one escalation handed over is the one to the reserve (critical).
    const reserve = renderIncidentNotice({ event: "escalated", severity: "critical", facts: { ...charge, socPct: 19, levelPct: 20 }, labels: LABELS });
    expect(reserve.subject).toBe("Critical: Kasana East: the battery is at its reserve");
    expect(reserve.body).toContain("at or under its reserve of 20% on 3 readings in a row. The last charge read was 19%.");
    const resolved = renderIncidentNotice({
      event: "resolved",
      severity: "critical",
      facts: { ...charge, socPct: 70, restorePct: 65, durationMs: 4 * 3_600_000 },
      labels: LABELS,
    });
    expect(resolved.subject).toBe("Resolved: Kasana East: the battery has charged again");
    expect(resolved.body).toContain("back above 65%, at 70%, on 3 readings in a row. It lasted about 4 hours");
  });

  it("says a low battery voltage, its critical level and the battery charging again in its own words, to a tenth of a volt", () => {
    const pack: Facts = { microgridId: MG, incidentId: INCIDENT, detector: "battery-voltage", subject: "site", startedAt: base.startedAt, at: base.at, readings: 3 };
    const opened = renderIncidentNotice({ event: "opened", severity: "warn", facts: { ...pack, packV: 47.64, levelV: 48 }, labels: LABELS });
    expect(opened.subject).toBe("Warning: Kasana East: the battery voltage is low");
    expect(opened.body).toContain("below 48 V while not charging on 3 readings in a row, since 9 Dec 2026, 14:00 (Africa/Kampala). The last pack voltage read was 47.6 V.");
    const critical = renderIncidentNotice({ event: "escalated", severity: "critical", facts: { ...pack, packV: 45.9, levelV: 46.5 }, labels: LABELS });
    expect(critical.subject).toBe("Critical: Kasana East: the battery voltage is critical");
    expect(critical.body).toContain("below its critical level of 46.5 V while not charging");
    const charging = renderIncidentNotice({ event: "resolved", severity: "critical", facts: { ...pack, packV: 52.1, durationMs: 3_600_000 }, labels: LABELS });
    expect(charging.subject).toBe("Resolved: Kasana East: the battery is charging again");
    expect(charging.body).toContain("charging on 3 readings in a row, at 52.1 V. It lasted about 1 hour");
  });

  it("says low meter voltage by a count of meters and a link, never a meter, and refuses a meter's id among the facts (#474)", () => {
    const summary: Facts = { microgridId: MG, incidentId: INCIDENT, detector: "meter-voltage", subject: "site", startedAt: base.startedAt, at: base.at, readings: 3 };
    const opened = renderIncidentNotice({ event: "opened", severity: "warn", facts: { ...summary, meters: 40, voltageV: 198.6, levelV: 207 }, labels: LABELS });
    expect(opened.subject).toBe("Warning: Kasana East: low voltage at 40 meters");
    expect(opened.body).toContain("40 meters at Kasana East have read below 207 V on 3 readings in a row, since 9 Dec 2026, 14:00 (Africa/Kampala). The lowest voltage read was 199 V. The incident's page lists the meters.");
    expect(opened.linkPath).toBe(`/microgrids/${MG}/incidents/${INCIDENT}`);
    const one = renderIncidentNotice({ event: "opened", severity: "warn", facts: { ...summary, meters: 1, voltageV: 200, levelV: 207 }, labels: LABELS });
    expect(one.subject).toBe("Warning: Kasana East: low voltage at 1 meter");
    expect(one.body).toContain("1 meter at Kasana East has read below 207 V");
    const critical = renderIncidentNotice({ event: "escalated", severity: "critical", facts: { ...summary, meters: 12, voltageV: 190, levelV: 196 }, labels: LABELS });
    expect(critical.subject).toBe("Critical: Kasana East: meter voltage is critical");
    expect(critical.body).toContain("12 meters at Kasana East are below the critical level of 196 V");
    const back = renderIncidentNotice({ event: "resolved", severity: "critical", facts: { ...summary, meters: 40, metersSilent: 0, restoreV: 216, durationMs: 3_600_000 }, labels: LABELS });
    expect(back.subject).toBe("Resolved: Kasana East: meter voltages are back");
    expect(back.body).toContain("Every meter at Kasana East that was low has read at or above 216 V on 3 readings in a row (40 meters read). It lasted about 1 hour");
    // Ended because its last low meters stopped reporting: it says so, and never that they are back.
    const dark = renderIncidentNotice({ event: "resolved", severity: "critical", facts: { ...summary, meters: 30, metersSilent: 10, restoreV: 216, durationMs: 600_000 }, labels: LABELS });
    expect(dark.subject).toBe("Resolved: Kasana East: no meter that reports is low");
    expect(dark.body).toContain("No meter at Kasana East that MGM can still read is low (30 meters read). 10 meters that were low stopped reporting before they recovered; their own incidents stay open, and the incident's page lists them.");
    expect(dark.body).not.toContain("216 V");
    // The facts hold no string a meter could be named by.
    const meterId = "88888888-8888-4888-8888-000000000001";
    for (const bad of [
      { ...summary, meters: 1, deviceId: meterId },
      { ...summary, meters: 1, meterName: "Unit 4" },
      { ...summary, subject: "meter" },
      { ...summary, meters: 0 },
      { ...summary, meters: 201 },
      { ...summary, meters: 1.5 },
      { ...summary, meters: 1, metersSilent: -1 },
      { ...summary, meters: 1, metersSilent: 201 },
      { ...summary, meters: 1, metersSilent: 0.5 },
    ]) {
      expect(IncidentNoticeFacts.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    for (const rendered of [opened, critical, back, dark]) expect(`${rendered.subject}${rendered.body}`).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("formats times in the zone given, UTC for an unknown one, and durations in words", () => {
    expect(formatInstant(Date.UTC(2026, 0, 5, 9, 0), "Africa/Kampala")).toBe("5 Jan 2026, 12:00 (Africa/Kampala)");
    expect(formatInstant(Date.UTC(2026, 0, 5, 9, 0), "Mars/Olympus")).toBe("5 Jan 2026, 09:00 (UTC)");
    expect(formatDuration(30_000)).toBe("less than a minute");
    expect(formatDuration(60_000)).toBe("about 1 minute");
    expect(formatDuration(59 * 60_000)).toBe("about 59 minutes");
    expect(formatDuration(120 * 60_000)).toBe("about 2 hours");
    expect(formatDuration((26 * 60 + 5) * 60_000)).toBe("about 1 day 2 hours");
  });
});
