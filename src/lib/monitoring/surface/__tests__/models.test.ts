/**
 * Monitoring's view and watcher models (MON 6, #473; RFC #454 § 6, § 7.1),
 * pure: what the incidents list, the incident page and the rules page show,
 * and what each watcher reports, from stored rows and fixed copy.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createFmt } from "@/lib/gui/fmt";
import { MAX_SIGNALS_PER_SOURCE } from "@/lib/gui/surface";
import { createDetectorRegistry } from "@/lib/monitoring/registry";
import { RESTORE_V_WARN_ABOVE, SetRuleBody } from "@/lib/monitoring/schemas";
import type { MonitoringIncident, MonitoringRule } from "@/lib/types/domain";
import { buildCheckingSignals, checkingReason, NOT_CHECKED_AFTER_MS, type CheckedMicrogrid } from "../checking-signals-model";
import { conditionOf, durationText } from "../copy";
import { buildIncidentModel, escalatedLabel, INCIDENT_KEYS, NO_NOTICES_TEXT, NOTICES_UNREADABLE_TEXT, noticeLine, NOTIFYING_OFF_TEXT } from "../incident-model";
import { buildIncidentsModel, INCIDENTS_KEYS, incidentState, lengthMs } from "../incidents-model";
import { buildIncidentSignals } from "../incidents-signals-model";
import {
  ALL_RULES_OFF_NOTICE,
  buildRulesModel,
  NO_GATEWAY_NOTICE,
  NOTIFYING_OFF_NOTICE,
  NO_BATTERY_DEVICE_NOTICE,
  noUsableReading,
  noUsableWarning,
  reserveCloseWarning,
  restoreVWarning,
  RULES_KEYS,
  settingsText,
  UNSET_SETTINGS_TEXT,
} from "../rules-model";

const fmt = createFmt({ locale: "en-GB" });
const ORG = "0e730000-0000-4000-8000-0000000000aa";
const MG = "0e730000-0000-4000-8002-0000000000aa";
const EDGE = "0e730000-0000-4000-8003-0000000000aa";
const NOW = new Date("2026-12-09T12:00:00Z");

const incident = (n: number, over: Partial<MonitoringIncident> = {}): MonitoringIncident => ({
  id: `0e730000-0000-4000-8005-${String(n).padStart(12, "0")}`,
  org_id: ORG,
  microgrid_id: MG,
  detector: "grid-outage",
  subject_edge_id: null,
  subject_device_id: null,
  severity: "warn",
  started_at: "2026-12-09T09:54:00Z",
  opened_at: "2026-12-09T10:00:00Z",
  escalated_at: null,
  resolved_at: null,
  resolution: null,
  facts: { voltageV: 0, floorV: 50, readings: 3 },
  ...over,
});

const keysOf = (model: { body: { sections: { fields: { key: string }[] }[] } }) => model.body.sections.flatMap((s) => s.fields.map((f) => f.key));
const fieldOf = (model: { body: { sections: { fields: { key: string; value: { text: string } }[] }[] } }, key: string) =>
  model.body.sections.flatMap((s) => s.fields).find((f) => f.key === key)?.value;

describe("the words", () => {
  it("names a condition by its detector and subject, a gateway by its MGM name and never a meter", () => {
    expect(conditionOf(incident(1), null)).toBe("Grid outage");
    expect(conditionOf(incident(1, { detector: "gateway-offline", subject_edge_id: EDGE }), "pi2")).toBe("Gateway pi2 offline");
    expect(conditionOf(incident(1, { detector: "gateway-offline", subject_edge_id: EDGE }), null)).toBe("Gateway (removed) offline");
    expect(conditionOf(incident(1, { detector: "gateway-offline" }), null)).toBe("Metering backend unreadable");
    expect(conditionOf(incident(1, { detector: "meter-voltage", subject_device_id: "d" }), null)).toBe("Low meter voltage at a meter");
    expect(conditionOf(incident(1, { detector: "new-thing" }), null)).toBe("A monitored condition");
  });

  it("gives a length in days, hours and minutes", () => {
    expect([0, 59_000, 60_000, 7_500_000, 90_060_000].map(durationText)).toEqual(["under a minute", "under a minute", "1 min", "2 h 5 min", "1 d 1 h 1 min"]);
  });
});

describe("monitoring.incidents", () => {
  it("lists open incidents as open and ended ones with how long they lasted, each leading to its page, with no action", () => {
    const model = buildIncidentsModel({
      microgridId: MG,
      timezone: "Africa/Kampala",
      incidents: [
        incident(1),
        incident(2, { resolved_at: "2026-12-08T19:13:00Z", resolution: "recovered", started_at: "2026-12-08T17:02:00Z", facts: { voltageV: 230, restoreV: 100, readings: 3, durationMs: 7_500_000 } }),
        incident(3, { resolved_at: "2026-12-07T09:00:00Z", resolution: "unchecked", started_at: "2026-12-07T08:00:00Z", facts: { readings: 3 } }),
      ],
      gatewayNames: new Map(),
      fmt,
    });
    expect(model.actions).toEqual([]);
    expect(model.links).toEqual([{ id: "monitoring.rules", label: "Rules", href: `/microgrids/${MG}/setup/monitoring` }]);
    expect(model.body.rows.map((r) => [r.cells.state.text, r.cells.length.text, r.href, r.actions.length])).toEqual([
      ["Open", "—", `/microgrids/${MG}/incidents/${incident(1).id}`, 0],
      ["Recovered", "2 h 5 min", `/microgrids/${MG}/incidents/${incident(2).id}`, 0],
      ["Unchecked", "1 h", `/microgrids/${MG}/incidents/${incident(3).id}`, 0],
    ]);
    for (const row of model.body.rows) expect(Object.keys(row.cells).every((k) => (INCIDENTS_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(model.body.rows[0].entity).toEqual({ kind: "monitoring.incident", id: incident(1).id, label: "Grid outage" });
  });

  it("states an incident by its resolution, and its length from the detector's own record first", () => {
    expect(incidentState({ resolved_at: null, resolution: null })).toBe("open");
    expect(incidentState({ resolved_at: "x", resolution: "unchecked" })).toBe("unchecked");
    expect(incidentState({ resolved_at: "x", resolution: "recovered" })).toBe("recovered");
    expect(lengthMs(incident(1))).toBeNull();
    expect(lengthMs(incident(1, { resolved_at: "2026-12-09T10:54:00Z", facts: { readings: 3, durationMs: 120_000 } }))).toBe(120_000);
    expect(lengthMs(incident(1, { resolved_at: "2026-12-09T10:54:00Z", facts: { readings: 3 } }))).toBe(3_600_000);
  });
});

describe("monitoring.incident", () => {
  const build = (over: Partial<Parameters<typeof buildIncidentModel>[0]> = {}) =>
    buildIncidentModel({
      organizationId: ORG,
      microgridId: MG,
      timezone: "Africa/Kampala",
      incident: incident(1),
      gatewayName: null,
      lastCheckedAt: "2026-12-09T11:58:00Z",
      notices: { kind: "counts", rows: [] },
      notifyingOn: true,
      fmt,
      ...over,
    });

  it("shows an open incident with when the microgrid was last checked, what was read, and where to look into the day", () => {
    const model = build();
    expect(model.title).toBe("Grid outage");
    expect(keysOf(model)).toEqual(["state", "severity", "condition", "started", "opened", "last_checked", "voltage", "floor", "readings", "notices", "subscriptions", "day", "investigations"]);
    expect(keysOf(model).every((k) => (INCIDENT_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(fieldOf(model, "notices")?.text).toBe(NO_NOTICES_TEXT);
    // The day in the microgrid's zone: 09:54 UTC is 12:54 in Kampala, the same day.
    expect(fieldOf(model, "day")).toMatchObject({ t: "ref", ref: { kind: "microgrid", id: MG, href: `/microgrids/${MG}/operations?date=2026-12-09` } });
    expect(fieldOf(model, "investigations")).toMatchObject({ ref: { href: `/microgrids/${MG}/investigations` } });
    expect(fieldOf(model, "subscriptions")).toMatchObject({ ref: { kind: "organization", id: ORG, href: `/organizations/${ORG}/notifications` } });
    // Only Monitoring's own pages are LinkRefs.
    expect(model.links?.map((l) => l.href)).toEqual([`/microgrids/${MG}/incidents`, `/microgrids/${MG}/setup/monitoring`]);
    expect(model.actions).toEqual([]);
  });

  it("shows a battery charge incident's charge, the level crossed and, once ended, where it ends, and calls its escalation time the last level change", () => {
    const low = build({
      incident: incident(1, { detector: "battery-charge", severity: "critical", escalated_at: "2026-12-09T11:30:00Z", facts: { socPct: 19.4, levelPct: 20, readings: 3 } }),
    });
    expect(low.title).toBe("Low battery charge");
    expect(keysOf(low)).toEqual(["state", "severity", "condition", "started", "opened", "escalated", "last_checked", "charge", "level", "readings", "notices", "subscriptions", "day", "investigations"]);
    expect(keysOf(low).every((k) => (INCIDENT_KEYS as readonly string[]).includes(k))).toBe(true);
    const fields = low.body.sections.flatMap((s) => s.fields);
    expect(fields.find((f) => f.key === "escalated")?.label).toBe("Last level change");
    expect(fieldOf(low, "charge")?.text).toBe("19%");
    expect(fieldOf(low, "level")?.text).toBe("20%");
    const ended = build({
      incident: incident(1, { detector: "battery-charge", resolved_at: "2026-12-09T15:00:00Z", resolution: "recovered", facts: { socPct: 70, restorePct: 65, readings: 3, durationMs: 3_600_000 } }),
    });
    expect(fieldOf(ended, "ends_above")?.text).toBe("65%");
    // Other detectors escalate at most once, so theirs stays "Escalated".
    expect(escalatedLabel("grid-outage")).toBe("Escalated");
  });

  it("lists a meter voltage summary's meters by name, each with its own state and voltage, under keys the view declares by prefix, and calls its escalation time the last change of level or count (#474)", () => {
    const device = (n: number) => `0e730000-0000-4000-8004-${String(n).padStart(12, "0")}`;
    const summary = incident(1, {
      detector: "meter-voltage",
      escalated_at: "2026-12-09T10:20:00Z",
      facts: { meters: 3, voltageV: 199.6, levelV: 207, readings: 2 },
    });
    const meter = (n: number, over: Partial<MonitoringIncident>) =>
      incident(10 + n, { detector: "meter-voltage", subject_device_id: device(n), facts: { voltageV: 200, levelV: 207, readings: 2 }, ...over });
    const model = build({
      incident: summary,
      meters: [
        // One opened inside the summary's quiet period, before the summary itself.
        { incident: meter(1, { started_at: "2026-12-09T09:40:00Z", opened_at: "2026-12-09T09:44:00Z" }), name: "Unit 1" },
        { incident: meter(2, { severity: "critical", facts: { voltageV: 190.4, levelV: 196, readings: 2 } }), name: null },
        { incident: meter(3, { resolved_at: "2026-12-09T11:00:00Z", resolution: "recovered", facts: { voltageV: 221, restoreV: 216, readings: 2, durationMs: 0 } }), name: "Unit 3" },
        // Meter 3 again: it went low a second time while the summary stayed open.
        { incident: meter(4, { subject_device_id: device(3), started_at: "2026-12-09T11:20:00Z", opened_at: "2026-12-09T11:24:00Z" }), name: "Unit 3" },
      ],
    });
    expect(model.title).toBe("Low meter voltage");
    const section = model.body.sections.find((s) => s.title === "Meters")!;
    // Keyed by each meter's own incident, so a meter's two incidents are two keys.
    expect(section.fields.map((f) => [f.key, f.label, f.value.text])).toEqual([
      [`meter_${meter(1, {}).id}`, "Unit 1", "Low, warn; 200 V read; began 9 Dec 2026, 12:40"],
      [`meter_${meter(2, {}).id}`, "(removed)", "Low, critical; 190.4 V read; began 9 Dec 2026, 12:54"],
      [`meter_${meter(3, {}).id}`, "Unit 3", "Back, warn; 221 V read; began 9 Dec 2026, 12:54; ended 9 Dec 2026, 14:00"],
      [`meter_${meter(4, {}).id}`, "Unit 3", "Low, warn; 200 V read; began 9 Dec 2026, 14:20"],
    ]);
    expect(new Set(section.fields.map((f) => f.key)).size).toBe(4);
    // Every key is declared: by name, or by the view's meter_ prefix.
    expect(keysOf(model).every((k) => (INCIDENT_KEYS as readonly string[]).includes(k) || k.startsWith("meter_"))).toBe(true);
    expect(model.body.sections.flatMap((s) => s.fields).find((f) => f.key === "escalated")?.label).toBe("Last change of level or count");
    expect(fieldOf(model, "meters_low")?.text).toBe("3");
    expect(model.body.sections.flatMap((s) => s.fields).find((f) => f.key === "meters_low")?.label).toBe("Meters below the level, at last change");
    expect(keysOf(model)).not.toContain("meters_silent");
    // Ended with low meters that stopped reporting: the page counts them.
    const ended = build({
      incident: { ...summary, resolved_at: "2026-12-09T12:00:00Z", resolution: "recovered", facts: { meters: 2, metersSilent: 1, restoreV: 216, readings: 2, durationMs: 0 } },
      meters: [],
    });
    expect(fieldOf(ended, "meters_low")?.text).toBe("2");
    expect(ended.body.sections.flatMap((s) => s.fields).find((f) => f.key === "meters_silent")).toMatchObject({ label: "Low meters that stopped reporting", value: { text: "1" } });
    expect(keysOf(ended).every((k) => (INCIDENT_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(model.body.sections.flatMap((s) => s.fields).find((f) => f.key === "voltage")?.label).toBe("Lowest meter voltage");
    // Opened on a check on which none of its low meters read: no voltage is shown, and none is made up.
    const unread = build({ incident: { ...summary, facts: { meters: 1, levelV: 207, readings: 2 } }, meters: [] });
    expect(keysOf(unread)).not.toContain("voltage");
    expect(fieldOf(unread, "meters_low")?.text).toBe("1");
    // No meter's name is in the title, the condition or the fields above its own section.
    expect(model.body.sections[0].fields.map((f) => f.value.text).join(" ")).not.toMatch(/Unit/);
    // With none overlapping any more, the section says so.
    expect(build({ incident: summary, meters: [] }).body.sections.find((s) => s.title === "Meters")?.fields.map((f) => f.key)).toEqual(["meters"]);
    // A meter's own incident, reached by its URL, names its meter; no Meters section.
    const own = build({ incident: meter(1, {}), meterName: "Unit 1" });
    expect(own.title).toBe("Low meter voltage at a meter");
    expect(own.body.sections[0].fields.find((f) => f.key === `meter_${device(1)}`)).toMatchObject({ label: "Meter", value: { text: "Unit 1" } });
    expect(own.body.sections.some((s) => s.title === "Meters")).toBe(false);
    expect(own.body.sections.flatMap((s) => s.fields).find((f) => f.key === "voltage")?.label).toBe("Voltage read");
    expect(escalatedLabel("meter-voltage")).toBe("Escalated");
  });

  it("takes the day from the microgrid's zone, not UTC", () => {
    const late = build({ incident: incident(1, { started_at: "2026-12-08T22:30:00Z" }) });
    expect(fieldOf(late, "day")).toMatchObject({ ref: { href: `/microgrids/${MG}/operations?date=2026-12-09` } });
  });

  it("says Notifying is off instead of counting, gives no subscriptions reference then, and says when counts cannot be read", () => {
    const off = build({ notices: { kind: "off" }, notifyingOn: false });
    expect(fieldOf(off, "notices")?.text).toBe(NOTIFYING_OFF_TEXT);
    expect(keysOf(off)).not.toContain("subscriptions");
    expect(fieldOf(build({ notices: { kind: "unreadable" } }), "notices")?.text).toBe(NOTICES_UNREADABLE_TEXT);
  });

  it("counts notices per event and their deliveries by status, never naming anyone", () => {
    const model = build({
      notices: {
        kind: "counts",
        rows: [
          { event: "resolved", notices: 1, pending: 1, sent: 1, failed: 1, dropped: 1 },
          { event: "opened", notices: 1, pending: 0, sent: 2, failed: 0, dropped: 0 },
          { event: "escalated", notices: 1, pending: 0, sent: 0, failed: 0, dropped: 0 },
        ],
      },
    });
    expect(model.body.sections.find((s) => s.title === "Notices")?.fields.map((f) => [f.key, f.value.text])).toEqual([
      ["notices_opened", "1 notice: 2 sent"],
      ["notices_escalated", "1 notice, nobody to send it to"],
      ["notices_resolved", "1 notice: 1 sent, 1 waiting, 1 failed, 1 not sent"],
      ["subscriptions", "Choose what you are told"],
    ]);
    expect(noticeLine({ event: "opened", notices: 2, pending: 3, sent: 0, failed: 0, dropped: 0 })).toBe("2 notices: 3 waiting");
  });

  it("shows an ended incident's length and no last check, and says an unchecked one did not recover", () => {
    const recovered = build({ incident: incident(1, { resolved_at: "2026-12-09T11:00:00Z", resolution: "recovered", facts: { voltageV: 230, restoreV: 100, readings: 3, durationMs: 3_900_000 } }) });
    expect(fieldOf(recovered, "length")?.text).toBe("1 h 5 min");
    expect(keysOf(recovered)).not.toContain("last_checked");
    expect(keysOf(recovered)).toContain("restore");
    expect(recovered.subtitle).toBeUndefined();
    const unchecked = build({ incident: incident(1, { resolved_at: "2026-12-09T11:00:00Z", resolution: "unchecked", facts: { readings: 3 } }) });
    expect(unchecked.subtitle).toMatch(/checking stopped/);
  });
});

const detectors = createDetectorRegistry().list();

describe("monitoring.rules", () => {
  const rule = (detector: string, enabled: boolean, params: Record<string, number | number[]>): MonitoringRule => ({
    id: detector,
    microgrid_id: MG,
    detector,
    enabled,
    params,
    created_at: "2026-12-01T08:00:00Z",
    updated_at: "2026-12-02T08:00:00Z",
    updated_by: null,
  });
  const build = (over: Partial<Parameters<typeof buildRulesModel>[0]> = {}) =>
    buildRulesModel({
      organizationId: ORG,
      microgridId: MG,
      timezone: "Africa/Kampala",
      rules: [],
      detectors,
      notifyingOn: true,
      hasGateway: true,
      lastCheckedAt: null,
      fmt,
      ...over,
    });

  it("shows the gateway check and the grid outage on their defaults until set, the battery rules off with no levels, and offers to change each from what it shows", () => {
    const model = build();
    expect(model.body.sections.map((s) => s.title)).toEqual(["Gateway offline", "Grid outage", "Low battery charge", "Low battery voltage", "Low meter voltage", "Checking"]);
    expect(keysOf(model).every((k) => (RULES_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(fieldOf(model, "gateway_offline_checked")?.text).toBe("On, with defaults");
    expect(fieldOf(model, "grid_outage_settings")?.text).toBe("Outage below 50 V, back at 100 V; 3 checks in a row; 30 min quiet after an incident");
    // No defaults: off, "no levels entered", never a suggested level.
    expect(fieldOf(model, "battery_charge_checked")?.text).toBe("Off: no levels entered");
    expect(fieldOf(model, "battery_charge_settings")?.text).toBe(UNSET_SETTINGS_TEXT);
    expect(fieldOf(model, "battery_charge_changed")?.text).toBe("Never");
    expect(fieldOf(model, "battery_voltage_checked")?.text).toBe("Off: no levels entered");
    expect(fieldOf(model, "meter_voltage_checked")?.text).toBe("Off: no levels entered");
    expect(fieldOf(model, "meter_voltage_settings")?.text).toBe(UNSET_SETTINGS_TEXT);
    expect(model.subtitle).toMatch(/battery rules and the meter voltage rule have no defaults/);
    expect(model.subtitle).toContain("at most 200 of them, and finds low voltage, not houses without power");
    expect(model.actions).toEqual([
      { action: "monitoring.set-rule", params: { id: MG }, label: "Change: Gateway offline", prefill: { detector: "gateway-offline", enabled: true, confirmations: 3, quiet_minutes: 30 } },
      {
        action: "monitoring.set-rule",
        params: { id: MG },
        label: "Change: Grid outage",
        prefill: { detector: "grid-outage", enabled: true, confirmations: 3, quiet_minutes: 30, floor_v: 50, restore_v: 100 },
      },
      { action: "monitoring.set-rule", params: { id: MG }, label: "Change: Low battery charge", prefill: { detector: "battery-charge", enabled: true, confirmations: 3, quiet_minutes: 30 } },
      { action: "monitoring.set-rule", params: { id: MG }, label: "Change: Low battery voltage", prefill: { detector: "battery-voltage", enabled: true, confirmations: 3, quiet_minutes: 30 } },
      { action: "monitoring.set-rule", params: { id: MG }, label: "Change: Low meter voltage", prefill: { detector: "meter-voltage", enabled: true, confirmations: 3, quiet_minutes: 30 } },
    ]);
    expect(model.notice).toBeUndefined();
    expect(fieldOf(model, "told")).toMatchObject({ ref: { href: `/organizations/${ORG}/notifications` } });
    expect(model.links?.map((l) => l.href)).toEqual([`/microgrids/${MG}/incidents`]);
  });

  it("shows a stored battery charge rule's levels in a sentence, and starts its form with its warn levels as rows", () => {
    const params = { levelsPct: [60, 40, 30], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 3, quietMinutes: 30 };
    const model = build({ rules: [rule("battery-charge", true, params)] });
    expect(fieldOf(model, "battery_charge_checked")?.text).toBe("On");
    expect(fieldOf(model, "battery_charge_settings")?.text).toBe(
      "Warn at 60%, 40%, 30%; critical at the 20% reserve; inverter cut-off 10%; ends above 65%; 3 checks in a row; 30 min quiet after an incident",
    );
    expect(model.actions[2].prefill).toEqual({
      detector: "battery-charge",
      enabled: true,
      confirmations: 3,
      quiet_minutes: 30,
      warn_levels: [{ level_pct: 60 }, { level_pct: 40 }, { level_pct: 30 }],
      reserve_pct: 20,
      cutoff_pct: 10,
      margin_pct: 5,
    });
    expect(SetRuleBody.safeParse(model.actions[2].prefill).success).toBe(true);
    expect(settingsText("battery-charge", { ...params, levelsPct: [] })).toBe(
      "Critical at the 20% reserve; inverter cut-off 10%; ends above 25%; 3 checks in a row; 30 min quiet after an incident",
    );
    expect(model.notice).toBeUndefined();
  });

  it("shows a stored battery voltage rule's levels in a sentence", () => {
    const model = build({ rules: [rule("battery-voltage", true, { warnV: 48, criticalV: 46.5, cutoffV: 44, confirmations: 3, quietMinutes: 30 })] });
    expect(fieldOf(model, "battery_voltage_settings")?.text).toBe(
      "Warn below 48 V, critical below 46.5 V while not charging; inverter cut-off 44 V; 3 checks in a row; 30 min quiet after an incident",
    );
    expect(model.actions[3].prefill).toEqual({ detector: "battery-voltage", enabled: true, confirmations: 3, quiet_minutes: 30, warn_v: 48, critical_v: 46.5, cutoff_v: 44 });
  });

  it("shows a meter voltage rule's levels, warns when no meter it reads has given a usable voltage for 30 minutes, and when its restore level may never be reached (#474)", () => {
    const meters = rule("meter-voltage", true, { warnV: 207, criticalV: 196, restoreV: 216, confirmations: 3, quietMinutes: 30 });
    const model = build({ rules: [meters] });
    expect(fieldOf(model, "meter_voltage_checked")?.text).toBe("On");
    expect(fieldOf(model, "meter_voltage_settings")?.text).toBe("Warn below 207 V, critical below 196 V at any meter; back at 216 V; 3 checks in a row; 30 min quiet after an incident");
    expect(model.actions.find((a) => (a.prefill as { detector?: string } | undefined)?.detector === "meter-voltage")?.prefill).toEqual({
      detector: "meter-voltage",
      enabled: true,
      warn_v: 207,
      critical_v: 196,
      restore_v: 216,
      confirmations: 3,
      quiet_minutes: 30,
    });
    const read = (lastReading: string, lastUsable: string | null) => [
      { detector: "meter-voltage", subjects: 41, usable: lastUsable ? 41 : 0, last_reading_at: lastReading, last_usable_at: lastUsable as string },
    ];
    // Its warning needs no battery device.
    expect(build({ rules: [meters], batterySource: false, coverage: read("2026-12-02T08:30:00Z", null) }).notice).toEqual({
      tone: "warning",
      text: noUsableWarning("meter-voltage"),
    });
    expect(noUsableWarning("meter-voltage")).toMatch(/no usable voltage from any meter it reads.*linked to a tenant today.*under 20 V counts as no reading/);
    expect(build({ rules: [meters], coverage: read("2026-12-02T09:00:00Z", "2026-12-02T08:58:00Z") }).notice).toBeUndefined();
    expect(build({ rules: [{ ...meters, enabled: false }], coverage: read("2026-12-02T09:00:00Z", null) }).notice).toBeUndefined();
    const high = rule("meter-voltage", true, { warnV: 207, criticalV: 196, restoreV: 255, confirmations: 3, quietMinutes: 30 });
    expect(build({ rules: [high] }).notice).toEqual({ tone: "warning", text: restoreVWarning(255, "meter-voltage") });
    expect(restoreVWarning(255, "meter-voltage")).toMatch(/counts a meter as back only at 255 V/);
  });

  it("warns at once, without refusing, while a battery rule is on and the microgrid has no battery device the check can read", () => {
    const charge = rule("battery-charge", true, { levelsPct: [40], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 3, quietMinutes: 30 });
    expect(build({ rules: [charge], batterySource: false }).notice).toEqual({ tone: "warning", text: NO_BATTERY_DEVICE_NOTICE });
    // With one, or when it could not be read: no warning.
    expect(build({ rules: [charge], batterySource: true }).notice).toBeUndefined();
    expect(build({ rules: [charge], batterySource: null }).notice).toBeUndefined();
    // No battery rule on: nothing to warn about.
    expect(build({ batterySource: false }).notice).toBeUndefined();
    expect(build({ rules: [{ ...charge, enabled: false }], batterySource: false }).notice).toBeUndefined();
  });

  it("warns while a battery-voltage rule is on and the site has given no usable pack voltage for 30 minutes since the rule was last changed, or since its last usable reading (#456 note 2)", () => {
    // Saved at 08:00 (updated_at).
    const pack = rule("battery-voltage", true, { warnV: 48, criticalV: 46, cutoffV: 44, confirmations: 3, quietMinutes: 30 });
    const read = (lastReading: string, lastUsable: string | null) => [
      { detector: "battery-voltage", subjects: 1, usable: lastUsable ? 1 : 0, last_reading_at: lastReading, last_usable_at: lastUsable as string },
    ];
    // Read for 30 minutes since it was saved, nothing usable: warned.
    expect(build({ rules: [pack], batterySource: true, coverage: read("2026-12-02T08:30:00Z", null) }).notice).toEqual({
      tone: "warning",
      text: noUsableWarning("battery-voltage"),
    });
    expect(noUsableWarning("battery-voltage")).toMatch(/Check the battery device in Setup › Edges .* or the rule's levels/);
    // Not yet 30 minutes: no warning.
    expect(build({ rules: [pack], batterySource: true, coverage: read("2026-12-02T08:29:59Z", null) }).notice).toBeUndefined();
    // Usable only before it was changed (levels entered for another pack): warned.
    expect(build({ rules: [pack], batterySource: true, coverage: read("2026-12-02T09:00:00Z", "2026-12-02T07:59:00Z") }).notice?.text).toBe(
      noUsableWarning("battery-voltage"),
    );
    // Usable since, and recent: no warning. Usable once, then nothing for 30 minutes (a sensor that died): warned.
    expect(build({ rules: [pack], batterySource: true, coverage: read("2026-12-02T09:00:00Z", "2026-12-02T08:58:00Z") }).notice).toBeUndefined();
    expect(build({ rules: [pack], batterySource: true, coverage: read("2026-12-02T09:30:00Z", "2026-12-02T09:00:00Z") }).notice?.text).toBe(
      noUsableWarning("battery-voltage"),
    );
    // Never read yet, coverage unreadable, the rule off, or no device at all (that warning instead): not this one.
    expect(build({ rules: [pack], batterySource: true, coverage: [] }).notice).toBeUndefined();
    expect(build({ rules: [pack], batterySource: true, coverage: null }).notice).toBeUndefined();
    expect(build({ rules: [{ ...pack, enabled: false }], batterySource: true, coverage: read("2026-12-02T09:00:00Z", null) }).notice).toBeUndefined();
    expect(build({ rules: [pack], batterySource: false, coverage: read("2026-12-02T09:00:00Z", null) }).notice).toEqual({ tone: "warning", text: NO_BATTERY_DEVICE_NOTICE });
    expect(noUsableReading({ updated_at: "2026-12-02T08:00:00Z" }, undefined)).toBe(false);
  });

  it("warns, without refusing, while the battery charge rule is on with its reserve less than 10 points above the cut-off", () => {
    const charge = (enabled: boolean, reservePct: number, cutoffPct: number) =>
      build({ rules: [rule("battery-charge", enabled, { levelsPct: [40], reservePct, cutoffPct, marginPct: 5, confirmations: 3, quietMinutes: 30 })] });
    expect(charge(true, 15, 10).notice).toEqual({ tone: "warning", text: reserveCloseWarning(15, 10) });
    expect(charge(true, 20, 10).notice).toBeUndefined();
    expect(charge(false, 15, 10).notice).toBeUndefined();
    expect(fieldOf(charge(true, 15, 10), "battery_charge_checked")?.text).toBe("On");
  });

  it("shows a stored rule as it is, off included, and starts its form there", () => {
    const model = build({ rules: [rule("grid-outage", false, { floorV: 60, restoreV: 120, confirmations: 4, quietMinutes: 45 })] });
    expect(fieldOf(model, "grid_outage_checked")?.text).toBe("Off");
    expect(fieldOf(model, "grid_outage_settings")?.text).toBe("Outage below 60 V, back at 120 V; 4 checks in a row; 45 min quiet after an incident");
    expect(model.actions[1].prefill).toEqual({ detector: "grid-outage", enabled: false, confirmations: 4, quiet_minutes: 45, floor_v: 60, restore_v: 120 });
    // Each form start is a body the action takes.
    for (const action of model.actions) expect(SetRuleBody.partial().safeParse(action.prefill).success, action.label).toBe(true);
  });

  it("says incidents show only in MGM while Notifying is off, and that a microgrid with no gateway has nothing to check", () => {
    const model = build({ notifyingOn: false, hasGateway: false });
    expect(model.notice).toEqual({ tone: "warning", text: `${NO_GATEWAY_NOTICE}\n${NOTIFYING_OFF_NOTICE}` });
    expect(fieldOf(model, "told")?.text).toMatch(/show only in MGM/);
    expect(fieldOf(model, "gateways")).toMatchObject({ ref: { href: `/microgrids/${MG}/setup/openems-backend` } });
  });

  it("says plainly that Monitoring is off for a microgrid with both rules off, and not while either is on", () => {
    const bothOff = build({
      rules: [
        rule("gateway-offline", false, { confirmations: 3, quietMinutes: 30 }),
        rule("grid-outage", false, { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 }),
      ],
    });
    expect(bothOff.notice).toEqual({ tone: "warning", text: ALL_RULES_OFF_NOTICE });
    // The scheduled check still reads such a microgrid's site (MON 5's run.ts
    // reads before it plans), so the notice must not say it is not read or checked.
    expect(ALL_RULES_OFF_NOTICE).not.toMatch(/not (read|checked)/);
    // One off and the other on its defaults: the check still runs the other.
    expect(build({ rules: [rule("grid-outage", false, { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 })] }).notice).toBeUndefined();
  });

  it(`warns in the page's warning notice while the grid outage rule is on with its restore level above ${RESTORE_V_WARN_ABOVE} V`, () => {
    const grid = (enabled: boolean, restoreV: number) =>
      build({ rules: [rule("grid-outage", enabled, { floorV: 50, restoreV, confirmations: 3, quietMinutes: 30 })] });
    // On at 251 V: warned, as a warning, once, and not as a field as well.
    const above = grid(true, 251);
    expect(above.notice).toEqual({ tone: "warning", text: restoreVWarning(251) });
    expect(above.notice?.text).toBe(
      "The grid outage rule counts the grid as back only at 251 V or above. If the site's supply never reaches that, an outage won't end on its own.",
    );
    expect(keysOf(above).every((k) => (RULES_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(above.body.sections.find((s) => s.title === "Grid outage")?.fields.map((f) => f.key)).toEqual([
      "grid_outage_checked",
      "grid_outage_settings",
      "grid_outage_changed",
    ]);
    // A warning, not a refusal: the rule is shown as it is, and its form starts there.
    expect(fieldOf(above, "grid_outage_checked")?.text).toBe("On");
    expect(above.actions[1].prefill).toMatchObject({ restore_v: 251 });
    // At the threshold: no warning.
    expect(grid(true, RESTORE_V_WARN_ABOVE).notice).toBeUndefined();
    // Turned off, however high: no warning, since an off rule opens and ends no outage.
    expect(grid(false, 260).notice).toBeUndefined();
    // Beside Notifying's notice, the warning comes first.
    expect(grid(true, 260).notice).toEqual({ tone: "warning", text: restoreVWarning(260) });
    expect(build({ rules: [rule("grid-outage", true, { floorV: 50, restoreV: 260, confirmations: 3, quietMinutes: 30 })], notifyingOn: false }).notice).toEqual({
      tone: "warning",
      text: `${restoreVWarning(260)}\n${NOTIFYING_OFF_NOTICE}`,
    });
    // The defaults (back at 100 V) get no warning.
    expect(build().notice).toBeUndefined();
  });

  it(`cautions in the form's restore level field, from the same threshold, that a site's supply may never reach above ${RESTORE_V_WARN_ABOVE} V`, () => {
    const restoreV = (z.toJSONSchema(SetRuleBody) as { properties: Record<string, { description?: string }> }).properties.restore_v;
    expect(restoreV.description).toMatch(new RegExp(`above ${RESTORE_V_WARN_ABOVE} V, a site's supply may never reach it$`));
  });

  it("writes a rule's settings in a sentence", () => {
    expect(settingsText("gateway-offline", { confirmations: 3, quietMinutes: 30 })).toBe("3 checks in a row; 30 min quiet after an incident");
  });
});

describe("monitoring.incidents watcher", () => {
  it("gives one signal per open incident, critical first, then the longest open, leading to its page, and caps them", () => {
    const signals = buildIncidentSignals({
      incidents: [
        incident(1),
        incident(2, { detector: "gateway-offline", subject_edge_id: EDGE, severity: "critical", opened_at: "2026-12-09T11:00:00Z", facts: { readings: 3 } }),
        incident(3, { resolved_at: "2026-12-09T11:00:00Z", resolution: "recovered" }),
      ],
      microgrids: new Map([[MG, { id: MG, name: "Example site", timezone: "Africa/Kampala" }]]),
      gatewayNames: new Map([[EDGE, "pi2"]]),
      fmt,
    });
    expect(signals.map((s) => [s.severity, s.title, s.href])).toEqual([
      ["critical", "Example site: Gateway pi2 offline", `/microgrids/${MG}/incidents/${incident(2).id}`],
      ["warn", "Example site: Grid outage", `/microgrids/${MG}/incidents/${incident(1).id}`],
    ]);
    expect(signals[0]).toMatchObject({ kind: "alarm", at: "2026-12-09T11:00:00.000Z", entity: { kind: "monitoring.incident" } });
    const many = buildIncidentSignals({ incidents: Array.from({ length: 60 }, (_, i) => incident(i + 10)), microgrids: new Map(), gatewayNames: new Map(), fmt });
    expect(many).toHaveLength(MAX_SIGNALS_PER_SOURCE);
  });
});

describe("monitoring.checking watcher", () => {
  const mg = (id: string, over: Partial<CheckedMicrogrid> = {}): CheckedMicrogrid => ({
    id,
    name: id,
    timezone: "Africa/Kampala",
    createdAt: "2026-11-01T08:00:00Z",
    hasGateway: true,
    ...over,
  });
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
  const on = (over: Partial<Pick<CheckedMicrogrid, "hasGateway"> & { anyRuleOn: boolean }> = {}) => ({ hasGateway: true, anyRuleOn: true, ...over });
  const rule = (microgrid: string, detector: string, enabled: boolean) => ({ microgrid_id: microgrid, detector, enabled, params: {} });
  const bothOff = (microgrid: string) => [rule(microgrid, "gateway-offline", false), rule(microgrid, "grid-outage", false)];

  it("judges Metering off first, then no gateway, then the last evaluation and attempt", () => {
    const fresh = { last_evaluated_at: ago(60_000), last_attempt_at: ago(60_000) };
    expect(checkingReason(on(), fresh, false, NOW)).toBe("metering_off");
    expect(checkingReason(on({ hasGateway: false }), fresh, true, NOW)).toBe("no_gateway");
    expect(checkingReason(on(), fresh, true, NOW)).toBeNull();
    expect(checkingReason(on(), { last_evaluated_at: ago(NOT_CHECKED_AFTER_MS - 1), last_attempt_at: null }, true, NOW)).toBeNull();
    expect(checkingReason(on(), { last_evaluated_at: ago(NOT_CHECKED_AFTER_MS), last_attempt_at: ago(60_000) }, true, NOW)).toBe("failing");
    expect(checkingReason(on(), { last_evaluated_at: null, last_attempt_at: ago(60_000) }, true, NOW)).toBe("failing");
    expect(checkingReason(on(), { last_evaluated_at: null, last_attempt_at: null }, true, NOW)).toBe("never");
    expect(checkingReason(on(), undefined, true, NOW)).toBe("never");
    expect(checkingReason(on(), { last_evaluated_at: ago(NOT_CHECKED_AFTER_MS), last_attempt_at: ago(NOT_CHECKED_AFTER_MS) }, true, NOW)).toBe("stale");
  });

  it("reports a microgrid tried and never evaluated (its attempts row only, 20261212180000) as critical, not as never checked", () => {
    const signals = buildCheckingSignals({
      microgrids: [mg("a-tried")],
      health: [{ microgrid_id: "a-tried", last_evaluated_at: null, last_attempt_at: ago(30_000) }],
      rules: [],
      detectors,
      meteringOn: true,
      now: NOW,
      fmt,
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ severity: "critical", title: "a-tried: checks are not completing", at: "2026-11-01T08:00:00.000Z" });
    expect(signals[0].facts).toBeUndefined();
  });

  it("gives one signal per microgrid not being checked, critical first, each leading to its rules page with a time that does not move", () => {
    const signals = buildCheckingSignals({
      microgrids: [mg("a-never"), mg("b-ok"), mg("c-stale"), mg("d-nogateway", { hasGateway: false }), mg("e-failing")],
      health: [
        { microgrid_id: "a-never", last_evaluated_at: null, last_attempt_at: null },
        { microgrid_id: "b-ok", last_evaluated_at: ago(60_000), last_attempt_at: ago(60_000) },
        { microgrid_id: "c-stale", last_evaluated_at: "2026-12-09T11:00:00Z", last_attempt_at: "2026-12-09T11:00:00Z" },
        { microgrid_id: "e-failing", last_evaluated_at: "2026-12-09T10:00:00Z", last_attempt_at: ago(30_000) },
      ],
      rules: [],
      detectors,
      meteringOn: true,
      now: NOW,
      fmt,
    });
    expect(signals.map((s) => [s.id, s.severity, s.kind, s.title, s.at])).toEqual([
      ["c-stale", "critical", "alarm", "c-stale: not checked for over ten minutes", "2026-12-09T11:00:00.000Z"],
      ["e-failing", "critical", "alarm", "e-failing: checks are not completing", "2026-12-09T10:00:00.000Z"],
      ["a-never", "warn", "alarm", "a-never: not checked yet", "2026-11-01T08:00:00.000Z"],
      ["d-nogateway", "warn", "your-move", "d-nogateway: cannot be checked until it has a gateway", "2026-11-01T08:00:00.000Z"],
    ]);
    for (const s of signals) expect(s.href).toBe(`/microgrids/${s.id}/setup/monitoring`);
  });

  it("reports every microgrid as not checked while Metering is off", () => {
    const signals = buildCheckingSignals({
      microgrids: [mg("a"), mg("b")],
      health: [{ microgrid_id: "a", last_evaluated_at: ago(60_000), last_attempt_at: ago(60_000) }],
      rules: [],
      detectors,
      meteringOn: false,
      now: NOW,
      fmt,
    });
    expect(signals.map((s) => s.title)).toEqual(["a: not being checked, because Metering is off", "b: not being checked, because Metering is off"]);
  });

  it("gives no signal for a microgrid with both rules off, however long ago it was checked, and still reports the others", () => {
    const stale = { last_evaluated_at: "2026-12-09T11:00:00Z", last_attempt_at: "2026-12-09T11:00:00Z" };
    const build = (meteringOn: boolean) =>
      buildCheckingSignals({
        microgrids: [mg("a-off"), mg("b-off-nogateway", { hasGateway: false }), mg("c-one-on")],
        health: [
          { microgrid_id: "a-off", ...stale },
          { microgrid_id: "c-one-on", ...stale },
        ],
        // c-one-on has its gateway check off and its grid outage on its defaults.
        rules: [...bothOff("a-off"), ...bothOff("b-off-nogateway"), rule("c-one-on", "gateway-offline", false)],
        detectors,
        meteringOn,
        now: NOW,
        fmt,
      });
    expect(build(true).map((s) => [s.id, s.severity, s.title])).toEqual([["c-one-on", "critical", "c-one-on: not checked for over ten minutes"]]);
    expect(build(false).map((s) => s.id)).toEqual(["c-one-on"]);
    expect(checkingReason(on({ anyRuleOn: false }), stale, true, NOW)).toBeNull();
    expect(checkingReason(on({ anyRuleOn: false, hasGateway: false }), undefined, false, NOW)).toBeNull();
  });
});
