/**
 * getConsumption with no provider named reads the microgrid's own provider,
 * as POST /api/metering/readings asks for it (#507): the `synthetic` provider
 * for the demonstration microgrid while MGM_METERING_FIXTURES is on, OpenEMS
 * for every other microgrid. The registry and the selector are the runtime's
 * own (the platform plugins, loaded as the root loads them), bound the way
 * compose.ts binds them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context, type Fiber } from "cordis";
import { loadPlatformPlugins, MeteringProvidersPlugin } from "@/lib/runtime/root";
import type { MeteringProviderFactories } from "@/lib/runtime/services";
import { MeteringCapability } from "../capability";
import { MeteringRegistry } from "../registry";
import { OpenEmsMeteringPlugin } from "../providers-plugin";
import { FixtureMeteringPlugin } from "../fixture/plugin";
import { DEMO_EDGE_ID, DEMO_METERS, DEMO_PERIOD } from "../fixture/demo-dataset";
import { DEMO_READINGS_SEED, periodUsage } from "../fixture/demo-readings";
import type { ManagedDevice, MeteringConnection, MeteringRepository } from "../repository";

const ORG_ID = "550e8400-e29b-41d4-a716-446655440000";
const MG_ID = "660e8400-e29b-41d4-a716-446655440000";
const deviceId = (n: number) => `660e8400-e29b-41d4-a716-4466554400${String(n).padStart(2, "0")}`;

const demoDevices: ManagedDevice[] = DEMO_METERS.map((meter, index) => ({
  id: deviceId(index + 1),
  name: meter.unitLabel,
  edgeId: "edge-row-1",
  deviceType: "consumption_meter",
  edgeOpenemsId: DEMO_EDGE_ID,
  componentId: meter.componentId,
}));

function repo(devices: ManagedDevice[]): MeteringRepository {
  return {
    getAuthenticatedUserId: async () => "user-1",
    getUserRoles: async () => [],
    isPluginEnabled: async () => true,
    getMicrogridOrganization: async (id: string) =>
      id === MG_ID ? { microgridId: MG_ID, communityId: "comm-1", orgId: ORG_ID } : null,
    getTenantOrganization: async () => null,
    getDeviceOrganization: async () => null,
    getStoredConnection: async () => null,
    getMicrogridTimezone: async () => DEMO_PERIOD.timezone,
    getManagedDevices: async () => devices,
    getHouseMeterIds: async () => [],
    getMicrogridEdges: async () => [],
    getKnownEdgeIds: async () => [],
    getAssignmentLinks: async () => [],
    insertMeterReading: async () => ({ id: "reading-1", error: null }),
    findMeterReadingAt: async () => null,
  };
}

const connection: MeteringConnection = {
  testStored: async () => ({ ok: true, edgeCount: 0, edges: [] }),
  testCandidate: async () => ({ ok: true, edgeCount: 0, edges: [] }),
  discover: async () => [],
};

/**
 * A client whose edges read answers these `openems_edge_id`s, and whose
 * microgrid has no OpenEMS connection stored.
 */
function edgesClient(...ids: string[]) {
  const rows = { data: ids.map((openems_edge_id) => ({ openems_edge_id })), error: null };
  const eq = vi.fn(() =>
    Object.assign(Promise.resolve(rows), {
      maybeSingle: async () => ({ data: null, error: null }),
    })
  );
  return { from: vi.fn(() => ({ select: vi.fn(() => ({ eq })) })) } as never;
}

let fibers: Fiber[] = [];

afterEach(async () => {
  for (const fiber of fibers.reverse()) await fiber.dispose();
  fibers = [];
  vi.unstubAllEnvs();
});

async function capabilityFor(options: { fixtures: string | undefined; edges: string[]; devices: ManagedDevice[] }) {
  vi.stubEnv("MGM_METERING_FIXTURES", options.fixtures);
  const root = new Context();
  fibers = await loadPlatformPlugins(root, [MeteringProvidersPlugin, OpenEmsMeteringPlugin, FixtureMeteringPlugin]);
  const providers = root.get("meteringProviders") as MeteringProviderFactories;
  const client = edgesClient(...options.edges);
  // As MeteringPlugin builds the request's registry and selector (compose.ts).
  const registry = new MeteringRegistry();
  for (const name of providers.names()) registry.register(name, providers.create(name, client));
  const capability = new MeteringCapability(
    repo(options.devices),
    { organizationId: ORG_ID, userId: "user-1", roles: [] },
    registry,
    connection,
    () => true,
    (microgridId) => providers.select(client, microgridId)
  );
  return { capability, registry };
}

const QUERY = { microgrid_id: MG_ID, start_date: DEMO_PERIOD.startDate, end_date: DEMO_PERIOD.endDate };

describe("getConsumption: the microgrid's own provider (#507)", () => {
  it("reads the eight demonstration meters from the synthetic provider, marked synthetic", async () => {
    const { capability } = await capabilityFor({ fixtures: "on", edges: [DEMO_EDGE_ID], devices: demoDevices });
    const result = await capability.getConsumption(QUERY);
    if (!result.ok) throw new Error(`expected readings, got ${JSON.stringify(result)}`);
    expect(result.data).toHaveLength(8);
    expect(result.data).toEqual(
      DEMO_METERS.map((meter, index) => ({
        deviceId: deviceId(index + 1),
        tenantId: null,
        usageKwh: periodUsage(DEMO_READINGS_SEED, meter, DEMO_PERIOD.startDate, DEMO_PERIOD.endDate).usageKwh,
        source: "synthetic",
        readAt: expect.any(String),
        synthetic: true,
      }))
    );
    // Missing data stays null, never zero (meters 007 and 008).
    expect(result.data.slice(6).map((row) => row.usageKwh)).toEqual([null, null]);
  });

  it("refuses a meter on the demonstration microgrid that is not a demonstration meter (400)", async () => {
    const stranger: ManagedDevice = { ...demoDevices[0], id: deviceId(99), componentId: "meter0" };
    const { capability } = await capabilityFor({
      fixtures: "on",
      edges: [DEMO_EDGE_ID],
      devices: [...demoDevices, stranger],
    });
    expect(await capability.getConsumption(QUERY)).toMatchObject({
      ok: false,
      status: 400,
      code: "METERING_INVALID_DATA",
    });
    // Asked for alone, too.
    expect(await capability.getConsumption({ ...QUERY, device_ids: [stranger.id] })).toMatchObject({
      ok: false,
      status: 400,
      code: "METERING_INVALID_DATA",
    });
  });

  it("refuses a microgrid that mixes synthetic and real edges (409), never falling back to OpenEMS", async () => {
    const { capability, registry } = await capabilityFor({
      fixtures: "on",
      edges: [DEMO_EDGE_ID, "edge0"],
      devices: demoDevices,
    });
    const resolve = vi.spyOn(registry, "resolve");
    expect(await capability.getConsumption(QUERY)).toMatchObject({
      ok: false,
      status: 409,
      code: "METERING_CONFIGURATION",
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("selects OpenEMS for a microgrid with real edges, as before", async () => {
    const { capability, registry } = await capabilityFor({ fixtures: "on", edges: ["edge0"], devices: [] });
    const resolve = vi.spyOn(registry, "resolve");
    // No meters: the read stops after the provider is resolved.
    expect(await capability.getConsumption(QUERY)).toMatchObject({ ok: false, status: 404, code: "metering_no_devices" });
    expect(resolve).toHaveBeenCalledWith("openems");
  });

  it("selects OpenEMS, never the synthetic provider, while MGM_METERING_FIXTURES is off", async () => {
    const { capability, registry } = await capabilityFor({ fixtures: undefined, edges: [DEMO_EDGE_ID], devices: demoDevices });
    const resolve = vi.spyOn(registry, "resolve");
    const result = await capability.getConsumption(QUERY);
    expect(resolve).toHaveBeenCalledWith("openems");
    expect(resolve).not.toHaveBeenCalledWith("synthetic");
    // OpenEMS's own refusal: this microgrid has no connection stored.
    expect(result).toMatchObject({ ok: false, status: 503, code: "METERING_CONFIGURATION" });
    expect(result.ok || result.message).toBe("Metering provider is not configured for this microgrid");
  });
});
