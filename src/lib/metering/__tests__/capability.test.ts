import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeteringCapability } from "../capability";
import { MeteringRegistry } from "../registry";
import { FixtureMeteringProvider } from "../fixture-provider";
import type {
  MeteringConnection,
  MeteringRepository,
  MeteringScope,
} from "../repository";

const ORG_ID = "550e8400-e29b-41d4-a716-446655440000";
const OTHER_ORG_ID = "550e8400-e29b-41d4-a716-446655440001";
const MG_ID = "660e8400-e29b-41d4-a716-446655440000";
const HH_ID = "660e8400-e29b-41d4-a716-446655440010";
const DEV_ID = "660e8400-e29b-41d4-a716-44665544aaaa";

const scope: MeteringScope = {
  organizationId: ORG_ID,
  userId: "user-1",
  roles: [],
};

function stubRepo(overrides: Partial<MeteringRepository> = {}): MeteringRepository {
  return {
    getAuthenticatedUserId: async () => "user-1",
    getUserRoles: async () => [],
    isPluginEnabled: async () => true,
    getMicrogridOrganization: async (id: string) =>
      id === MG_ID
        ? { microgridId: MG_ID, communityId: "comm-1", orgId: ORG_ID }
        : null,
    getTenantOrganization: async (id: string) =>
      id === HH_ID
        ? { tenantId: HH_ID, microgridId: MG_ID, orgId: ORG_ID }
        : null,
    getDeviceOrganization: async (id: string) =>
      id === DEV_ID
        ? { deviceId: DEV_ID, microgridId: MG_ID, orgId: ORG_ID }
        : null,
    getStoredConnection: async () => null,
    getMicrogridTimezone: async () => "Africa/Kampala",
    getManagedDevices: async () => [
      {
        id: DEV_ID,
        name: "Meter 01",
        edgeId: "edge-1",
        deviceType: "consumption_meter",
        edgeOpenemsId: "edge0",
        componentId: "meter0",
      },
    ],
    getHouseMeterIds: async () => [],
    getMicrogridEdges: async () => [],
    getKnownEdgeIds: async () => [],
    getAssignmentLinks: async () => [],
    insertMeterReading: async () => ({ id: "reading-1", error: null }),
    findMeterReadingAt: async () => null,
    ...overrides,
  };
}

function stubConnection(
  overrides: Partial<MeteringConnection> = {}
): MeteringConnection {
  return {
    testStored: async () => ({ ok: true, edgeCount: 0, edges: [] }),
    testCandidate: async () => ({ ok: true, edgeCount: 0, edges: [] }),
    discover: async () => [],
    ...overrides,
  };
}

function setup(
  repoOverrides: Partial<MeteringRepository> = {},
  connectionOverrides: Partial<MeteringConnection> = {},
  provider: "openems" | "fixture" = "fixture"
) {
  const registry = new MeteringRegistry();
  if (provider === "fixture") {
    registry.register(
      "fixture",
      new FixtureMeteringProvider([
        {
          deviceId: DEV_ID,
          startDate: "2026-09-01",
          endDate: "2026-09-30",
          timezone: "Africa/Kampala",
          usageKwh: 42.5,
        },
      ])
    );
  }
  const capability = new MeteringCapability(
    stubRepo(repoOverrides),
    scope,
    registry,
    stubConnection(connectionOverrides),
    () => true
  );
  return { capability, registry };
}

describe("MeteringCapability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects cross-organization microgrids without touching the provider", async () => {
    const { capability, registry } = setup();
    const resolve = vi.spyOn(registry, "resolve");
    const result = await capability.getConsumption({
      microgrid_id: "660e8400-e29b-41d4-a716-446655440099",
      start_date: "2026-09-01",
      end_date: "2026-09-30",
    });
    expect(result).toMatchObject({
      ok: false,
      status: 403,
      code: "metering_scope_mismatch",
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  describe("a failed organization lookup", () => {
    const unreadable = async () => {
      throw new Error("canceling statement due to statement timeout");
    };
    let log: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      log = vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => log.mockRestore());

    it("answers 503, not a scope mismatch, for a microgrid, and does not touch the provider", async () => {
      const { capability, registry } = setup({ getMicrogridOrganization: unreadable });
      const resolve = vi.spyOn(registry, "resolve");
      const result = await capability.getConsumption({
        microgrid_id: MG_ID,
        start_date: "2026-09-01",
        end_date: "2026-09-30",
      });
      expect(result).toEqual({
        ok: false,
        status: 503,
        code: "metering_microgrid_unavailable",
        message: "This microgrid could not be looked up. Try again shortly.",
      });
      expect(resolve).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain("statement timeout");
      expect(log).toHaveBeenCalledWith(
        "MGM microgrid organization could not be read",
        expect.objectContaining({ message: expect.stringContaining("statement timeout") })
      );
    });

    it("answers 503, not a scope mismatch, for a tenant's assignment history", async () => {
      const getAssignmentLinks = vi.fn(async () => []);
      const { capability } = setup({ getTenantOrganization: unreadable, getAssignmentLinks });
      const result = await capability.getAssignmentHistory(HH_ID);
      expect(result).toMatchObject({ ok: false, status: 503, code: "metering_tenant_unavailable" });
      expect(getAssignmentLinks).not.toHaveBeenCalled();
    });

    it("answers 503, not a scope mismatch, for an opening register, and writes nothing", async () => {
      const insertMeterReading = vi.fn(async () => ({ id: "reading-1", error: null }));
      const { capability } = setup({ getDeviceOrganization: unreadable, insertMeterReading });
      const result = await capability.recordOpeningRegister({
        deviceId: DEV_ID,
        readingKwh: 10,
        readAt: "2026-09-01T00:00:00Z",
      });
      expect(result).toMatchObject({ ok: false, status: 503, code: "metering_device_unavailable" });
      expect(insertMeterReading).not.toHaveBeenCalled();
    });

    it("still answers 403 for a microgrid, tenant or device that is not there", async () => {
      const { capability } = setup({
        getMicrogridOrganization: async () => null,
        getTenantOrganization: async () => null,
        getDeviceOrganization: async () => null,
      });
      const consumption = await capability.getConsumption({
        microgrid_id: MG_ID,
        start_date: "2026-09-01",
        end_date: "2026-09-30",
      });
      const history = await capability.getAssignmentHistory(HH_ID);
      const opening = await capability.recordOpeningRegister({
        deviceId: DEV_ID,
        readingKwh: 10,
        readAt: "2026-09-01T00:00:00Z",
      });
      for (const result of [consumption, history, opening]) {
        expect(result).toMatchObject({ ok: false, status: 403, code: "metering_scope_mismatch" });
      }
    });
  });

  it("fails closed when the metering plugin is disabled", async () => {
    const { capability } = setup({ isPluginEnabled: async () => false });
    const result = await capability.getConsumption({
      microgrid_id: MG_ID,
      start_date: "2026-09-01",
      end_date: "2026-09-30",
    });
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      code: "metering_disabled",
    });
  });

  it("returns per-meter consumption with source and timestamp, preserving nulls", async () => {
    const { capability } = setup(
      {
        getManagedDevices: async () => [
          {
            id: DEV_ID,
            name: "Meter 01",
            edgeId: "edge-1",
            deviceType: "consumption_meter",
            edgeOpenemsId: "edge0",
            componentId: "meter0",
          },
          {
            id: "660e8400-e29b-41d4-a716-44665544bbbb",
            name: "Meter 02",
            edgeId: "edge-1",
            deviceType: "consumption_meter",
            edgeOpenemsId: "edge0",
            componentId: "meter1",
          },
        ],
      },
      {},
      "fixture"
    );
    // Fixture has no reading for meter1 → provider throws; surface as error,
    // never a substituted zero.
    const result = await capability.getConsumption({
      microgrid_id: MG_ID,
      start_date: "2026-09-01",
      end_date: "2026-09-30",
      provider: "fixture",
    });
    expect(result).toMatchObject({ ok: false, code: "METERING_INVALID_DATA" });
  });

  it("returns consumption rows with tenant attribution", async () => {
    const { capability } = setup(
      {
        getAssignmentLinks: async () => [
          {
            id: "link-1",
            tenantId: HH_ID,
            deviceId: DEV_ID,
            role: "primary_consumption_meter",
            effectiveFrom: "2026-01-01",
            effectiveTo: null,
          },
        ],
      },
      {},
      "fixture"
    );
    const result = await capability.getConsumption({
      microgrid_id: MG_ID,
      tenant_ids: [HH_ID],
      start_date: "2026-09-01",
      end_date: "2026-09-30",
      provider: "fixture",
    });
    if (!result.ok) throw new Error("expected consumption");
    expect(result.data).toEqual([
      {
        deviceId: DEV_ID,
        tenantId: HH_ID,
        usageKwh: 42.5,
        source: "fixture",
        readAt: expect.any(String),
        synthetic: true,
      },
    ]);
  });

  it("rejects unknown meters with an actionable 404", async () => {
    const { capability } = setup({}, {}, "fixture");
    const result = await capability.getConsumption({
      microgrid_id: MG_ID,
      device_ids: ["660e8400-e29b-41d4-a716-44665544cccc"],
      start_date: "2026-09-01",
      end_date: "2026-09-30",
      provider: "fixture",
    });
    expect(result).toMatchObject({
      ok: false,
      status: 404,
      code: "metering_unknown_device",
    });
  });

  it("rejects inverted date ranges", async () => {
    const { capability } = setup();
    const result = await capability.getConsumption({
      microgrid_id: MG_ID,
      start_date: "2026-09-30",
      end_date: "2026-09-01",
    });
    expect(result).toMatchObject({
      ok: false,
      status: 422,
      code: "metering_invalid_range",
    });
  });

  describe("when a repository read fails", () => {
    const throwing = (message: string) => async () => {
      throw new Error(message);
    };
    const consumption = {
      microgrid_id: MG_ID,
      start_date: "2026-09-01",
      end_date: "2026-09-30",
      provider: "fixture",
    };

    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("answers consumption with 503 metering_devices_unavailable, not metering_no_devices", async () => {
      const { capability, registry } = setup({ getManagedDevices: throwing("Could not read devices: timeout") });
      const resolve = vi.spyOn(registry, "resolve");
      const getReadings = vi.fn();
      resolve.mockReturnValue({ getReadings });
      expect(await capability.getConsumption(consumption)).toEqual({
        ok: false,
        status: 503,
        code: "metering_devices_unavailable",
        message: "This microgrid's meters could not be read. Try again shortly.",
      });
      expect(getReadings).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith("MGM devices could not be read", {
        name: "Error",
        message: "Could not read devices: timeout",
      });
    });

    it("answers consumption with 503 metering_timezone_unavailable, not the UTC fallback, when no zone is given", async () => {
      const getManagedDevices = vi.fn(async () => []);
      const { capability } = setup({
        getMicrogridTimezone: throwing("Could not read the microgrid's timezone: timeout"),
        getManagedDevices,
      });
      expect(await capability.getConsumption(consumption)).toMatchObject({
        ok: false,
        status: 503,
        code: "metering_timezone_unavailable",
      });
      expect(getManagedDevices).not.toHaveBeenCalled();
    });

    it("does not read the stored zone when the query gives one", async () => {
      const getMicrogridTimezone = vi.fn(throwing("not called"));
      const { capability } = setup({ getMicrogridTimezone });
      const result = await capability.getConsumption({ ...consumption, timezone: "Africa/Kampala" });
      expect(result.ok).toBe(true);
      expect(getMicrogridTimezone).not.toHaveBeenCalled();
    });

    it("answers assignment history with 503 metering_devices_unavailable, not ids for names", async () => {
      const { capability } = setup({ getManagedDevices: throwing("Could not read edges: timeout") });
      expect(await capability.getAssignmentHistory(HH_ID)).toMatchObject({
        ok: false,
        status: 503,
        code: "metering_devices_unavailable",
      });
    });

    it("answers discovery with 503 metering_devices_unavailable, not every meter unregistered", async () => {
      const { capability } = setup(
        { getManagedDevices: throwing("Could not read devices: timeout") },
        { discover: async () => [{ edgeId: "edge0", online: true, components: [{ id: "meter0", name: "Meter" }] }] }
      );
      expect(await capability.discoverMeters(MG_ID)).toMatchObject({
        ok: false,
        status: 503,
        code: "metering_devices_unavailable",
      });
    });
  });

  it("computes assignment history with gaps and boundary evidence", async () => {
    const { capability } = setup({
      getAssignmentLinks: async () => [
        {
          id: "link-1",
          tenantId: HH_ID,
          deviceId: DEV_ID,
          role: "primary_consumption_meter",
          effectiveFrom: "2026-01-01",
          effectiveTo: "2026-03-01",
        },
        {
          id: "link-2",
          tenantId: HH_ID,
          deviceId: "660e8400-e29b-41d4-a716-44665544bbbb",
          role: "primary_consumption_meter",
          effectiveFrom: "2026-04-01",
          effectiveTo: null,
        },
      ],
    });
    const result = await capability.getAssignmentHistory(HH_ID);
    if (!result.ok) throw new Error("expected history");
    expect(result.data.entries).toHaveLength(2);
    expect(result.data.entries[1].current).toBe(true);
    expect(result.data.gaps).toEqual([
      { from: "2026-03-01", to: "2026-04-01" },
    ]);
  });

  it("validates opening registers and rejects duplicates", async () => {
    const { capability } = setup();
    const badReading = await capability.recordOpeningRegister({
      deviceId: DEV_ID,
      readingKwh: -5,
      readAt: "2026-09-01T00:00:00Z",
    });
    expect(badReading).toMatchObject({
      ok: false,
      status: 422,
      code: "metering_invalid_reading",
    });

    const future = await capability.recordOpeningRegister({
      deviceId: DEV_ID,
      readingKwh: 10,
      readAt: "2999-01-01T00:00:00Z",
    });
    expect(future).toMatchObject({
      ok: false,
      status: 422,
      code: "metering_invalid_read_at",
    });

    const { capability: dupeCap } = setup({
      findMeterReadingAt: async () => ({ id: "reading-9" }),
    });
    const dupe = await dupeCap.recordOpeningRegister({
      deviceId: DEV_ID,
      readingKwh: 10,
      readAt: "2026-09-01T00:00:00Z",
    });
    expect(dupe).toMatchObject({
      ok: false,
      status: 409,
      code: "metering_duplicate_reading",
    });

    const ok = await capability.recordOpeningRegister({
      deviceId: DEV_ID,
      readingKwh: 10,
      readAt: "2026-09-01T00:00:00Z",
    });
    expect(ok).toEqual({ ok: true, data: { id: "reading-1" } });
  });

  it("rejects opening registers for other organizations", async () => {
    const { capability } = setup({
      getDeviceOrganization: async () => ({
        deviceId: DEV_ID,
        microgridId: MG_ID,
        orgId: OTHER_ORG_ID,
      }),
    });
    const result = await capability.recordOpeningRegister({
      deviceId: DEV_ID,
      readingKwh: 10,
      readAt: "2026-09-01T00:00:00Z",
    });
    expect(result).toMatchObject({
      ok: false,
      status: 403,
      code: "metering_scope_mismatch",
    });
  });

  it("delegates connection tests and maps auth failures", async () => {
    const { capability } = setup(
      {},
      {
        testStored: async () => ({
          ok: false,
          code: "auth_failed",
          message: "bad creds",
        }),
      }
    );
    const result = await capability.testConnection(MG_ID);
    expect(result).toEqual({
      ok: true,
      data: { ok: false, code: "auth_failed", message: "bad creds" },
    });
  });
});

/**
 * Every method that calls the capability's plugin re-check reads plugin state
 * just before acting. The lookups that resolve the organization run first;
 * anything else on the repository, the connection or the provider registry
 * runs only once the re-check passes. Whether the wording matches the gate's
 * is checked end to end, through the real repository, in
 * runtime/__tests__/compose-fail-closed.test.ts.
 */
const READ_BEFORE_RECHECK = new Set<string>([
  "getMicrogridOrganization",
  "getDeviceOrganization",
  "isPluginEnabled",
]);

const GATED: { method: string; run: (capability: MeteringCapability) => Promise<unknown> }[] = [
  { method: "testConnection", run: (c) => c.testConnection(MG_ID) },
  { method: "discoverMeters", run: (c) => c.discoverMeters(MG_ID) },
  {
    method: "getConsumption",
    run: (c) =>
      c.getConsumption({ microgrid_id: MG_ID, start_date: "2026-09-01", end_date: "2026-09-30" }),
  },
  {
    method: "recordOpeningRegister",
    run: (c) =>
      c.recordOpeningRegister({ deviceId: DEV_ID, readingKwh: 10, readAt: "2026-09-01T00:00:00Z" }),
  },
  { method: "getSiteDay", run: (c) => c.getSiteDay({ microgrid_id: MG_ID, date: "2026-09-01" }) },
  {
    method: "getSiteDays",
    run: (c) =>
      c.getSiteDays({ microgrid_id: MG_ID, start_date: "2026-09-01", end_date: "2026-09-30" }),
  },
];

function spiedSetup(isPluginEnabled: MeteringRepository["isPluginEnabled"]) {
  const spyAll = <T extends object>(stub: T) =>
    Object.fromEntries(
      Object.entries(stub).map(([name, fn]) => [name, vi.fn(fn)])
    ) as unknown as T & Record<string, ReturnType<typeof vi.fn>>;
  const repo = spyAll(stubRepo({ isPluginEnabled }));
  const connection = spyAll(stubConnection());
  const registry = new MeteringRegistry();
  const resolve = vi.spyOn(registry, "resolve");
  const capability = new MeteringCapability(repo, scope, registry, connection, () => true);
  const calledAfterRecheck = () => [
    ...Object.entries(repo)
      .filter(([name, spy]) => !READ_BEFORE_RECHECK.has(name) && spy.mock.calls.length > 0)
      .map(([name]) => name),
    ...Object.entries(connection)
      .filter(([, spy]) => spy.mock.calls.length > 0)
      .map(([name]) => `connection.${name}`),
    ...(resolve.mock.calls.length > 0 ? ["registry.resolve"] : []),
  ];
  return { capability, repo, calledAfterRecheck };
}

describe("MeteringCapability plugin re-check", () => {
  it.each(GATED)("$method answers 409 and acts on nothing when the plugin is disabled", async ({ run }) => {
    const { capability, repo, calledAfterRecheck } = spiedSetup(async () => false);
    const result = await run(capability);
    expect(result).toMatchObject({ ok: false, status: 409, code: "metering_disabled" });
    expect(repo.isPluginEnabled).toHaveBeenCalledWith(ORG_ID);
    expect(calledAfterRecheck()).toEqual([]);
  });

  it.each(GATED)("$method answers 503 and acts on nothing when plugin state cannot be read", async ({ run }) => {
    const { capability, repo, calledAfterRecheck } = spiedSetup(async () => {
      throw new Error("canceling statement due to statement timeout");
    });
    const result = await run(capability);
    expect(result).toMatchObject({ ok: false, status: 503, code: "metering_gate_unavailable" });
    expect(repo.isPluginEnabled).toHaveBeenCalledWith(ORG_ID);
    expect(calledAfterRecheck()).toEqual([]);
  });

  it.each(GATED)("$method goes on past the re-check when the plugin is enabled", async ({ run }) => {
    // Keeps the two refusals above from passing vacuously.
    const { capability, calledAfterRecheck } = spiedSetup(async () => true);
    await run(capability);
    expect(calledAfterRecheck()).not.toEqual([]);
  });
});
