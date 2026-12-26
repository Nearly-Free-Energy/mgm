/**
 * composeMonitoringReader (#471; RFC #454 § 3.1, § 4.9): the composer that
 * reads stored incidents while Monitoring is off. It authorizes the
 * organization first, asks the plugin gate never, and hands out the read of
 * stored incidents and nothing else. composeMonitoring, beside it, refuses
 * while the plugin is off (its refusals against the gate's are in
 * src/lib/runtime/__tests__/compose-fail-closed.test.ts).
 *
 * The database-backed half (the real policy, the plugin off in the database)
 * is in src/lib/supabase/__tests__/monitoring_records.test.ts.
 */
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { MonitoringIncident } from "@/lib/types/domain";
import { composeMonitoring, composeMonitoringReader, type MonitoringReaderComposition } from "../compose";
import type { MonitoringCapabilityContract, MonitoringReaderContract, MonitoringRepository } from "../repository";

let user: { id: string } | null = { id: "user-1" };
let roles: unknown[] = [];
/** Plugin states the mocked read was asked about: a read composer asks none. */
const asked: string[] = [];
/** Every repository method called, by name. */
const called: string[] = [];

vi.mock("@/lib/auth/access", () => ({
  getCurrentUserRoles: async () => roles,
}));

vi.mock("@/lib/plugins/state", () => ({
  isPluginEnabledForOrg: async (_supabase: unknown, _org: string, plugin: string) => {
    asked.push(plugin);
    return false;
  },
}));

const ORG_ID = "550e8400-e29b-41d4-a716-446655440000";
const OTHER_ORG_ID = "550e8400-e29b-41d4-a716-4466554400ff";
const MICROGRID = "550e8400-e29b-41d4-a716-446655440002";
const INCIDENT = "550e8400-e29b-41d4-a716-446655440010";
const METER_INCIDENT = "550e8400-e29b-41d4-a716-446655440011";
const METER = "550e8400-e29b-41d4-a716-446655440020";

const row = (over: Partial<MonitoringIncident> = {}): MonitoringIncident => ({
  id: INCIDENT,
  org_id: ORG_ID,
  microgrid_id: MICROGRID,
  detector: "gateway-offline",
  subject_edge_id: null,
  subject_device_id: null,
  severity: "critical",
  started_at: "2026-12-09T09:54:00Z",
  opened_at: "2026-12-09T09:58:00Z",
  escalated_at: null,
  resolved_at: "2026-12-09T10:30:00Z",
  resolution: "recovered",
  facts: { readings: 3, durationMs: 1_800_000 },
  ...over,
});

// The Supabase repository, replaced by one that records what is called on
// it: the plugin is off throughout, so a read that reaches `isPluginEnabled`
// or the write function shows here.
vi.mock("../infrastructure/supabase-repository", () => {
  const track = <T>(name: string, value: T) =>
    vi.fn(async () => {
      called.push(name);
      return value;
    });
  return {
    createSupabaseMonitoringRepository: (): MonitoringRepository => ({
      isPluginEnabled: track("isPluginEnabled", false),
      getMicrogridOrganization: track("getMicrogridOrganization", { microgridId: MICROGRID, orgId: ORG_ID }),
      listRules: track("listRules", { data: [], error: null }),
      listIncidents: track("listIncidents", { data: [row()], error: null }),
      getIncident: track("getIncident", { data: row(), error: null }),
      listMeterIncidents: track("listMeterIncidents", {
        data: [row({ id: METER_INCIDENT, detector: "meter-voltage", subject_device_id: METER, facts: { voltageV: 200, levelV: 207, readings: 3 } })],
        error: null,
      }),
      listOpenIncidents: track("listOpenIncidents", { data: [row({ resolved_at: null, resolution: null })], error: null }),
      setRule: track("setRule", { data: null, error: { message: "x" } }),
      health: track("health", { data: [], error: null }),
      listOrganizationRules: track("listOrganizationRules", { data: [], error: null }),
      coverage: track("coverage", { data: [], error: null }),
      hasBatterySource: track("hasBatterySource", true),
    }),
  };
});

const supabase = () => ({ auth: { getUser: async () => ({ data: { user } }) } }) as never;
const manager = (org = ORG_ID) => ({ user_id: "user-1", role: "org_manager", scope_type: "org", scope_id: org });

async function compose(organizationId = ORG_ID): Promise<MonitoringReaderComposition> {
  const composed = await composeMonitoringReader({ supabase: supabase(), organizationId });
  if (!composed.ok) throw new Error(`refused: ${composed.code}`);
  return composed.data;
}

describe("composeMonitoringReader", () => {
  beforeEach(() => {
    asked.length = 0;
    called.length = 0;
    user = { id: "user-1" };
    roles = [manager()];
  });

  afterEach(() => vi.clearAllMocks());

  it("rejects a malformed organization id and a missing session before reading anything", async () => {
    expect(await composeMonitoringReader({ supabase: supabase(), organizationId: "not-a-uuid" })).toMatchObject({
      ok: false,
      status: 400,
      code: "monitoring_invalid_org",
    });
    user = null;
    expect(await composeMonitoringReader({ supabase: supabase(), organizationId: ORG_ID })).toMatchObject({
      ok: false,
      status: 401,
      code: "monitoring_unauthenticated",
    });
    expect(asked).toEqual([]);
    expect(called).toEqual([]);
  });

  it.each([
    ["no role at all", []],
    ["a tenant-only account", [{ user_id: "user-1", role: "tenant", scope_type: "tenant", scope_id: ORG_ID }]],
    ["an org manager of another organization", [manager(OTHER_ORG_ID)]],
  ])("refuses %s with 403, as composeMonitoring does, and reads nothing", async (_name, held) => {
    roles = held;
    for (const composer of [composeMonitoringReader, composeMonitoring]) {
      expect(await composer({ supabase: supabase(), organizationId: ORG_ID })).toMatchObject({
        ok: false,
        status: 403,
        code: "monitoring_forbidden",
      });
    }
    expect(asked).toEqual([]);
    expect(called).toEqual([]);
  });

  it("answers while the plugin is off, and never asks the plugin gate, where composeMonitoring refuses", async () => {
    const reader = await compose();
    expect(await reader.monitoring.getIncident(INCIDENT)).toMatchObject({ ok: true, data: { id: INCIDENT } });
    expect(await reader.monitoring.listIncidents(MICROGRID)).toMatchObject({ ok: true, data: [{ id: INCIDENT }] });
    expect(asked).toEqual([]);
    expect(called.sort()).toEqual(["getIncident", "getMicrogridOrganization", "listIncidents"]);
    expect(await composeMonitoring({ supabase: supabase(), organizationId: ORG_ID })).toMatchObject({
      ok: false,
      status: 409,
      code: "monitoring_disabled",
    });
    expect(asked).toEqual(["monitoring"]);
  });

  it("refuses another organization's incident through a composition for this one", async () => {
    roles = [{ user_id: "user-1", role: "super_admin", scope_type: "org", scope_id: OTHER_ORG_ID }];
    const other = await compose(OTHER_ORG_ID);
    expect(await other.monitoring.getIncident(INCIDENT)).toMatchObject({
      ok: false,
      status: 403,
      code: "monitoring_scope_mismatch",
    });
    expect(await other.monitoring.listIncidents(MICROGRID)).toMatchObject({
      ok: false,
      status: 403,
      code: "monitoring_scope_mismatch",
    });
  });

  it("hands out the incident reads, the checking times and the organization's rules and nothing else, on the object and on its type", async () => {
    const reader = await compose();
    expect(Object.keys(reader.monitoring).sort()).toEqual(["getIncident", "health", "listIncidents", "listMeterIncidents", "listOpenIncidents", "listOrganizationRules"]);
    for (const other of ["setRule", "listRules"]) {
      expect(other in reader.monitoring, other).toBe(false);
    }
    expectTypeOf<keyof MonitoringReaderContract>().toEqualTypeOf<
      "listIncidents" | "getIncident" | "listMeterIncidents" | "listOpenIncidents" | "health" | "listOrganizationRules"
    >();
    expectTypeOf<MonitoringReaderContract["listMeterIncidents"]>().toEqualTypeOf<MonitoringCapabilityContract["listMeterIncidents"]>();
    expectTypeOf<MonitoringReaderContract["getIncident"]>().toEqualTypeOf<MonitoringCapabilityContract["getIncident"]>();
    expectTypeOf<MonitoringReaderContract["listIncidents"]>().toEqualTypeOf<MonitoringCapabilityContract["listIncidents"]>();
    expectTypeOf<MonitoringReaderContract["listOpenIncidents"]>().toEqualTypeOf<MonitoringCapabilityContract["listOpenIncidents"]>();
    expectTypeOf<MonitoringReaderContract["health"]>().toEqualTypeOf<MonitoringCapabilityContract["health"]>();
    expectTypeOf<MonitoringReaderContract["listOrganizationRules"]>().toEqualTypeOf<MonitoringCapabilityContract["listOrganizationRules"]>();
    // @ts-expect-error a reader composition has no write step to call
    void reader.monitoring.setRule;
    expect(called).not.toContain("setRule");
  });

  it("reads the organization's open incidents, the checking times and the rules while the plugin is off, asking no gate", async () => {
    const reader = await compose();
    expect(await reader.monitoring.listOpenIncidents()).toMatchObject({ ok: true, data: [{ id: INCIDENT, resolved_at: null }] });
    expect(await reader.monitoring.health()).toEqual({ ok: true, data: [] });
    expect(await reader.monitoring.listOrganizationRules()).toEqual({ ok: true, data: [] });
    expect(called).toEqual(["listOpenIncidents", "health", "listOrganizationRules"]);
    expect(asked).toEqual([]);
  });

  it("reads a meter voltage summary's meters' incidents while the plugin is off, asking no gate, and none for any other incident (#474)", async () => {
    const reader = await compose();
    const summary = row({ detector: "meter-voltage", facts: { meters: 1, voltageV: 200, levelV: 207, readings: 3 } });
    expect(await reader.monitoring.listMeterIncidents(summary)).toMatchObject({ ok: true, data: [{ id: METER_INCIDENT, subject_device_id: METER }] });
    expect(await reader.monitoring.listMeterIncidents(row())).toEqual({ ok: true, data: [] });
    expect(await reader.monitoring.listMeterIncidents({ ...summary, org_id: OTHER_ORG_ID })).toMatchObject({ ok: false, code: "monitoring_scope_mismatch" });
    expect(called).toEqual(["listMeterIncidents"]);
    expect(asked).toEqual([]);
  });

  it("refuses its reads after dispose", async () => {
    const reader = await compose();
    await reader.dispose();
    expect(await reader.monitoring.getIncident(INCIDENT)).toMatchObject({ ok: false, code: "monitoring_scope_disposed" });
    expect(await reader.monitoring.listIncidents(MICROGRID)).toMatchObject({ ok: false, code: "monitoring_scope_disposed" });
    expect(called).toEqual([]);
  });
});
