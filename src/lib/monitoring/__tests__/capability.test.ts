/**
 * The Monitoring capability over a fake repository: what it checks before it
 * calls the database (the request's shape, the detector's own params check,
 * the plugin's state before a write, the microgrid's organization), and how
 * it answers a refusal (by the DETAIL the function raised, and the field its
 * HINT names).
 */
import { describe, expect, it, vi } from "vitest";
import type { MonitoringIncident, MonitoringRule } from "@/lib/types/domain";
import { MonitoringCapability } from "../capability";
import { MONITORING_DISABLED_MESSAGE } from "../errors";
import { createDetectorRegistry } from "../registry";
import type { MonitoringRepository, MonitoringScope } from "../repository";

const ORG = "550e8400-e29b-41d4-a716-44665544000a";
const OTHER_ORG = "550e8400-e29b-41d4-a716-44665544000b";
const MICROGRID = "550e8400-e29b-41d4-a716-44665544000c";
const INCIDENT = "550e8400-e29b-41d4-a716-44665544000d";
const scope: MonitoringScope = { organizationId: ORG, userId: "user-1", roles: [] };

const GRID = { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 };

const rule: MonitoringRule = {
  id: "550e8400-e29b-41d4-a716-44665544000e",
  microgrid_id: MICROGRID,
  detector: "grid-outage",
  enabled: true,
  params: GRID,
  created_at: "2026-12-09T10:00:00Z",
  updated_at: "2026-12-09T10:00:00Z",
  updated_by: "user-1",
};

const COVERAGE = { detector: "battery-voltage", subjects: 1, usable: 0, last_reading_at: "2026-12-09T10:40:00Z", last_usable_at: null };

const incident = (over: Partial<MonitoringIncident> = {}): MonitoringIncident => ({
  id: INCIDENT,
  org_id: ORG,
  microgrid_id: MICROGRID,
  detector: "grid-outage",
  subject_edge_id: null,
  subject_device_id: null,
  severity: "warn",
  started_at: "2026-12-09T09:54:00Z",
  opened_at: "2026-12-09T09:58:00Z",
  escalated_at: null,
  resolved_at: null,
  resolution: null,
  facts: { voltageV: 0, floorV: 50, readings: 3 },
  ...over,
});

function repo(overrides: Partial<MonitoringRepository> = {}): MonitoringRepository {
  return {
    isPluginEnabled: vi.fn(async () => true),
    getMicrogridOrganization: vi.fn(async () => ({ microgridId: MICROGRID, orgId: ORG })),
    listRules: vi.fn(async () => ({ data: [rule], error: null })),
    listIncidents: vi.fn(async () => ({ data: [incident()], error: null })),
    getIncident: vi.fn(async () => ({ data: incident(), error: null })),
    listMeterIncidents: vi.fn(async () => ({ data: [], error: null })),
    listOpenIncidents: vi.fn(async () => ({ data: [incident()], error: null })),
    setRule: vi.fn(async () => ({ data: rule, error: null })),
    health: vi.fn(async () => ({ data: [], error: null })),
    listOrganizationRules: vi.fn(async () => ({ data: [rule], error: null })),
    coverage: vi.fn(async () => ({ data: [COVERAGE], error: null })),
    hasBatterySource: vi.fn(async () => true),
    ...overrides,
  };
}

const capability = (r: MonitoringRepository, active = true) =>
  new MonitoringCapability(r, scope, createDetectorRegistry(), () => active);

describe("MonitoringCapability.setRule", () => {
  it("sets a valid rule through the database function, with the params as given", async () => {
    const r = repo();
    expect(await capability(r).setRule(MICROGRID, { detector: "grid-outage", enabled: true, params: GRID })).toEqual({
      ok: true,
      data: rule,
    });
    expect(r.setRule).toHaveBeenCalledWith({ microgridId: MICROGRID, detector: "grid-outage", enabled: true, params: GRID });
  });

  it("refuses with the gate's copy while the plugin is off, before reading the request", async () => {
    const r = repo({ isPluginEnabled: vi.fn(async () => false) });
    expect(await capability(r).setRule(MICROGRID, null)).toEqual({
      ok: false,
      status: 409,
      code: "monitoring_disabled",
      message: MONITORING_DISABLED_MESSAGE,
    });
    expect(r.setRule).not.toHaveBeenCalled();
  });

  it("answers 503 when the plugin state cannot be read", async () => {
    const r = repo({ isPluginEnabled: vi.fn(async () => Promise.reject(new Error("down"))) });
    expect(await capability(r).setRule(MICROGRID, { detector: "grid-outage", enabled: true, params: GRID })).toMatchObject({
      ok: false,
      status: 503,
      code: "monitoring_gate_unavailable",
    });
  });

  it.each([
    ["no body", null, "detector"],
    ["no detector", { enabled: true, params: GRID }, "detector"],
    ["enabled not a boolean", { detector: "grid-outage", enabled: "yes", params: GRID }, "enabled"],
    ["params not an object", { detector: "grid-outage", enabled: true, params: [1] }, "params"],
  ])("refuses %s as an invalid request", async (_name, input, field) => {
    const r = repo();
    expect(await capability(r).setRule(MICROGRID, input)).toMatchObject({
      ok: false,
      status: 400,
      code: "monitoring_invalid_request",
      field,
    });
    expect(r.setRule).not.toHaveBeenCalled();
  });

  it("refuses a detector the registry does not hold, and names the first field the detector's own check refuses", async () => {
    const r = repo();
    expect(await capability(r).setRule(MICROGRID, { detector: "no-such-detector", enabled: true, params: {} })).toMatchObject({
      ok: false,
      status: 400,
      code: "monitoring_detector_unknown",
      field: "detector",
    });
    // meter-voltage is held to its own check since MON 7 (#474).
    expect(await capability(r).setRule(MICROGRID, { detector: "meter-voltage", enabled: true, params: {} })).toMatchObject({
      ok: false,
      status: 400,
      code: "monitoring_params_invalid",
      field: "params.confirmations",
    });
    expect(
      await capability(r).setRule(MICROGRID, { detector: "grid-outage", enabled: true, params: { ...GRID, restoreV: 40 } })
    ).toMatchObject({ ok: false, status: 400, code: "monitoring_params_invalid", field: "params.restoreV" });
    expect(r.setRule).not.toHaveBeenCalled();
  });

  it("refuses a microgrid of another organization before writing", async () => {
    const r = repo({ getMicrogridOrganization: vi.fn(async () => ({ microgridId: MICROGRID, orgId: OTHER_ORG })) });
    expect(await capability(r).setRule(MICROGRID, { detector: "grid-outage", enabled: true, params: GRID })).toMatchObject({
      ok: false,
      status: 403,
      code: "monitoring_scope_mismatch",
    });
    expect(r.setRule).not.toHaveBeenCalled();
  });

  it("answers the database's refusal by its DETAIL, never by the status PostgREST put on it", async () => {
    // A battery detector is in the registry and not yet in the database's
    // lists (20261209110000 header item 2).
    const r = repo({
      setRule: vi.fn(async () => ({
        data: null,
        error: { code: "22023", details: "monitoring_detector_unknown", message: "x" },
      })),
    });
    const battery = { levelsPct: [40], reservePct: 20, cutoffPct: 10, marginPct: 5, confirmations: 3, quietMinutes: 30 };
    expect(await capability(r).setRule(MICROGRID, { detector: "battery-charge", enabled: true, params: battery })).toMatchObject({
      ok: false,
      status: 400,
      code: "monitoring_detector_unknown",
    });
    const params = repo({
      setRule: vi.fn(async () => ({
        data: null,
        error: { code: "22023", details: "monitoring_params_invalid", hint: "params:too_large", message: "x" },
      })),
    });
    expect(await capability(params).setRule(MICROGRID, { detector: "grid-outage", enabled: true, params: GRID })).toMatchObject({
      ok: false,
      status: 400,
      code: "monitoring_params_invalid",
      field: "params",
    });
  });

  it("refuses once the request's scope has ended", async () => {
    const r = repo();
    expect(await capability(r, false).setRule(MICROGRID, { detector: "grid-outage", enabled: true, params: GRID })).toMatchObject({
      ok: false,
      code: "monitoring_scope_disposed",
    });
    expect(r.isPluginEnabled).not.toHaveBeenCalled();
  });
});

describe("MonitoringCapability reads", () => {
  it("lists a microgrid's rules and incidents after checking its organization, asking no plugin", async () => {
    const r = repo({ isPluginEnabled: vi.fn(async () => false) });
    const c = capability(r);
    expect(await c.listRules(MICROGRID)).toEqual({ ok: true, data: [rule] });
    expect(await c.listIncidents(MICROGRID, { openOnly: true, limit: 10 })).toEqual({ ok: true, data: [incident()] });
    expect(r.listIncidents).toHaveBeenCalledWith(MICROGRID, { openOnly: true, limit: 10 });
    expect(r.isPluginEnabled).not.toHaveBeenCalled();
  });

  it("refuses a malformed id, an out-of-range limit and another organization's microgrid", async () => {
    const c = capability(repo({ getMicrogridOrganization: vi.fn(async () => null) }));
    expect(await c.listRules("nope")).toMatchObject({ status: 400, code: "monitoring_invalid_microgrid_id" });
    expect(await c.listIncidents(MICROGRID, { limit: 201 })).toMatchObject({ status: 400, code: "monitoring_invalid_limit" });
    expect(await c.listIncidents(MICROGRID)).toMatchObject({ status: 403, code: "monitoring_scope_mismatch" });
    const failing = capability(repo({ getMicrogridOrganization: vi.fn(async () => Promise.reject(new Error("x"))) }));
    expect(await failing.listRules(MICROGRID)).toMatchObject({ status: 503, code: "monitoring_unavailable" });
  });

  it("answers one incident of this organization, 404 for none, and a scope mismatch for another organization's", async () => {
    expect(await capability(repo()).getIncident(INCIDENT)).toEqual({ ok: true, data: incident() });
    expect(await capability(repo({ getIncident: vi.fn(async () => ({ data: null, error: null })) })).getIncident(INCIDENT)).toMatchObject({
      status: 404,
      code: "monitoring_not_found",
    });
    expect(
      await capability(repo({ getIncident: vi.fn(async () => ({ data: incident({ org_id: OTHER_ORG }), error: null })) })).getIncident(INCIDENT)
    ).toMatchObject({ status: 403, code: "monitoring_scope_mismatch" });
    expect(await capability(repo()).getIncident("x")).toMatchObject({ status: 400, code: "monitoring_invalid_incident_id" });
  });

  it("leaves out a listed incident of another organization", async () => {
    const r = repo({ listIncidents: vi.fn(async () => ({ data: [incident(), incident({ id: "x", org_id: OTHER_ORG })], error: null })) });
    expect(await capability(r).listIncidents(MICROGRID)).toEqual({ ok: true, data: [incident()] });
  });

  it("reads the organization's health, and maps its refusal", async () => {
    const r = repo({
      health: vi.fn(async () => ({ data: null, error: { code: "42501", details: "monitoring_forbidden", message: "x" } })),
    });
    expect(await capability(r).health()).toMatchObject({ status: 403, code: "monitoring_forbidden" });
    expect(r.health).toHaveBeenCalledWith(ORG);
  });

  it("reads what each detector has read on a microgrid, and whether it has a readable battery device, after checking its organization (#474)", async () => {
    const r = repo();
    expect(await capability(r).coverage(MICROGRID)).toEqual({ ok: true, data: [COVERAGE] });
    expect(r.coverage).toHaveBeenCalledWith(MICROGRID);
    expect(await capability(r).hasBatterySource(MICROGRID)).toEqual({ ok: true, data: true });
    // Another organization's microgrid is refused before either read.
    const other = repo({ getMicrogridOrganization: vi.fn(async () => ({ microgridId: MICROGRID, orgId: OTHER_ORG })) });
    expect(await capability(other).coverage(MICROGRID)).toMatchObject({ ok: false, code: "monitoring_scope_mismatch" });
    expect(await capability(other).hasBatterySource(MICROGRID)).toMatchObject({ ok: false, code: "monitoring_scope_mismatch" });
    expect(other.coverage).not.toHaveBeenCalled();
    expect(other.hasBatterySource).not.toHaveBeenCalled();
    // A failed read of the devices is unavailable, not "no battery".
    const down = repo({ hasBatterySource: vi.fn(async () => Promise.reject(new Error("down"))) });
    expect(await capability(down).hasBatterySource(MICROGRID)).toMatchObject({ ok: false, status: 503 });
    const refused = repo({ coverage: vi.fn(async () => ({ data: null, error: { code: "42501", details: "monitoring_forbidden", message: "x" } })) });
    expect(await capability(refused).coverage(MICROGRID)).toMatchObject({ status: 403, code: "monitoring_forbidden" });
  });

  it("reads the organization's stored rules for this request's organization, and maps their refusal", async () => {
    const r = repo();
    expect(await capability(r).listOrganizationRules()).toEqual({ ok: true, data: [rule] });
    expect(r.listOrganizationRules).toHaveBeenCalledWith(ORG);
    const refused = repo({
      listOrganizationRules: vi.fn(async () => ({ data: null, error: { code: "42501", message: "permission denied" } })),
    });
    expect(await capability(refused).listOrganizationRules()).toMatchObject({ ok: false });
    expect(await capability(repo(), false).listOrganizationRules()).toMatchObject({ code: "monitoring_scope_disposed" });
  });
});
