/**
 * Metering's site reader for Monitoring's scheduled check (../site-reader.ts;
 * RFC #454 § 4.1, § 4.9, § 5.1): it answers only for the microgrids the run
 * took, asks Metering's own state first, chooses the devices as the daily
 * operations view does, and tells a backend that cannot be read (an input)
 * from MGM's own failure, a source with nothing to read, and the job's time
 * bound. Never throws, and logs no backend's text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const enabled = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<boolean>>());
vi.mock("@/lib/plugins/state", () => ({ isPluginEnabledForOrg: enabled }));
// The OpenEMS provider's stored connection, for the cases that run the real
// provider: each case says what the configuration read gives or throws.
const getMicrogridEmsConfig = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<unknown>>());
vi.mock("@/lib/openems/config", () => ({ getMicrogridEmsConfig }));

import { OpenEmsError } from "@/lib/openems/errors";
import { obtainKeycloakToken } from "@/lib/openems/keycloak";
import { MeteringProviderFactories } from "@/lib/runtime/services";
import { MeteringError } from "../errors";
import { FixtureMeteringProvider, SYNTHETIC_EDGE_ID_PREFIX } from "../fixture-provider";
import { syntheticSupports } from "../fixture/plugin";
import { createOpenEmsMeteringProvider } from "../openems-provider";
import { createMeteringSiteReader } from "../site-reader";
import type { ManagedDevice } from "../repository";
import type { MeteringProvider, SiteNow, SiteNowRequest } from "../types";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MG = "11111111-1111-4111-8111-111111111111";
const EDGE = "22222222-2222-4222-8222-222222222222";
const SITE: SiteNow = { readAt: 1, gateways: [{ edgeId: EDGE, state: "online", at: 1 }], grid: {}, battery: {}, meters: [] };

const devices: ManagedDevice[] = [
  { id: "d-grid", name: "Grid", edgeId: EDGE, deviceType: "grid_meter", edgeOpenemsId: "edge0", componentId: "meter0" },
  { id: "d-ess", name: "Battery", edgeId: EDGE, deviceType: "battery", edgeOpenemsId: "edge0", componentId: "ess0" },
  { id: "d-house", name: "House", edgeId: EDGE, deviceType: "consumption_meter", edgeOpenemsId: "edge0", componentId: "meter5" },
];

function reader(
  o: {
    provider?: Partial<MeteringProvider>;
    select?: () => Promise<string>;
    /** A real registry in place of the stub, for the cases that exercise provider selection. */
    registry?: MeteringProviderFactories;
    /** The microgrid's edges' OpenEMS ids, read by the reader and by any selector (one edge, `edge0`, by default). */
    edgeIds?: string[];
    devices?: ManagedDevice[];
    edgesError?: boolean;
    devicesError?: boolean;
    /** The meters linked to a tenant on the day asked (the house meter, by default). */
    houseMeterIds?: string[];
    linksError?: boolean;
    timezone?: string | null;
  } = {}
) {
  const readSiteNow = vi.fn(async (request: SiteNowRequest) => {
    void request;
    return SITE;
  });
  const provider: MeteringProvider = { getReadings: vi.fn(), readSiteNow, ...o.provider } as MeteringProvider;
  const providers = o.registry ?? {
    select: vi.fn(o.select ?? (async () => "openems")),
    create: vi.fn(() => provider),
  };
  const edgeRows = (o.edgeIds ?? ["edge0"]).map((id, index) => ({ id: index === 0 ? EDGE : `edge-row-${index}`, openems_edge_id: id }));
  const client = {
    from: vi.fn(() => ({
      select: () => ({
        eq: async () => (o.edgesError ? { data: null, error: { message: "x" } } : { data: edgeRows, error: null }),
      }),
    })),
  };
  const repository = {
    getManagedDevices: vi.fn(async () => {
      if (o.devicesError) throw new MeteringError("devices read failed", "METERING_UNAVAILABLE", 503);
      return o.devices ?? devices;
    }),
    getMicrogridTimezone: vi.fn(async () => (o.timezone === undefined ? "Africa/Kampala" : o.timezone)),
    getHouseMeterIds: vi.fn(async (microgridId: string, date: string) => {
      void microgridId;
      void date;
      if (o.linksError) throw new MeteringError("links read failed", "METERING_UNAVAILABLE", 503);
      return o.houseMeterIds ?? ["d-house"];
    }),
  };
  const siteReader = createMeteringSiteReader({
    client: client as never,
    organizationId: ORG,
    microgridIds: [MG],
    providers: providers as never,
    repository,
  });
  return { siteReader, readSiteNow, providers, repository, provider };
}

/** A registry holding the real OpenEMS provider as the fallback, as OpenEmsMeteringPlugin registers it. */
function openEmsRegistry(): MeteringProviderFactories {
  const registry = new MeteringProviderFactories();
  registry.register("openems", (supabase) => createOpenEmsMeteringProvider(supabase), { fallback: true });
  return registry;
}

const PILOT_ENV = ["MGM_OPENEMS_MICROGRID_ID", "MGM_OPENEMS_URL", "MGM_OPENEMS_USERNAME", "MGM_OPENEMS_PASSWORD"] as const;

afterEach(() => {
  enabled.mockReset();
  getMicrogridEmsConfig.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("the site reader", () => {
  it("reads the gateways and the devices the daily view chooses, with the caller's signal, through the microgrid's provider", async () => {
    enabled.mockResolvedValue(true);
    const { siteReader, readSiteNow, providers } = reader();
    const signal = new AbortController().signal;
    expect(await siteReader.readSiteNow(MG, { signal })).toEqual({ status: "read", gatewayEdgeIds: [EDGE], meterDeviceIds: ["d-house"], site: SITE });
    expect(enabled).toHaveBeenCalledWith(expect.anything(), ORG, "metering");
    expect(providers.select).toHaveBeenCalledWith(expect.anything(), MG);
    const request = readSiteNow.mock.calls[0][0];
    expect(request).toMatchObject({
      microgridId: MG,
      signal,
      sources: {
        gateways: [{ edgeId: EDGE, edgeOpenemsId: "edge0" }],
        battery: { id: "d-ess", edgeOpenemsId: "edge0", componentId: "ess0" },
        gridMeter: { id: "d-grid", edgeOpenemsId: "edge0", componentId: "meter0" },
        meters: [{ id: "d-house", edgeOpenemsId: "edge0", componentId: "meter5" }],
      },
    });
  });

  it("reads the house meters the daily view reads for the microgrid's own day: linked to a tenant that day, readable, by id, at most 200 (#474)", async () => {
    enabled.mockResolvedValue(true);
    vi.useFakeTimers({ toFake: ["Date"] });
    // 22:30 UTC on 5 January is 01:30 on 6 January in Kampala.
    vi.setSystemTime(Date.UTC(2026, 0, 5, 22, 30));
    try {
      const many: ManagedDevice[] = Array.from({ length: 205 }, (_, i) => ({
        id: `d-m${String(i).padStart(3, "0")}`,
        name: `Z meter ${204 - i}`,
        edgeId: EDGE,
        deviceType: "consumption_meter",
        edgeOpenemsId: "edge0",
        componentId: `meter${i + 10}`,
      }));
      const linked = [
        ...many.map((d) => d.id),
        // Linked, but not a consumption meter, or not readable: not a house meter read.
        "d-grid",
        "d-unreadable",
      ];
      const { siteReader, readSiteNow, repository } = reader({
        devices: [
          ...devices,
          ...many,
          { id: "d-unreadable", name: "No component", edgeId: EDGE, deviceType: "consumption_meter", edgeOpenemsId: "edge0", componentId: "" },
        ],
        houseMeterIds: linked,
      });
      const answer = await siteReader.readSiteNow(MG);
      expect(repository.getHouseMeterIds).toHaveBeenCalledWith(MG, "2026-01-06");
      const expected = many.map((d) => d.id).slice(0, 200);
      expect(answer).toMatchObject({ status: "read", meterDeviceIds: expected });
      expect(readSiteNow.mock.calls[0][0].sources.meters.map((m) => m.id)).toEqual(expected);
      // The unlinked house meter is not read.
      expect(expected).not.toContain("d-house");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads no tenant meter links, zone or meter when the caller asks for no meters (meter-voltage does not run)", async () => {
    enabled.mockResolvedValue(true);
    const { siteReader, readSiteNow, repository } = reader({ linksError: true });
    expect(await siteReader.readSiteNow(MG, { meters: false })).toEqual({ status: "read", gatewayEdgeIds: [EDGE], meterDeviceIds: [], site: SITE });
    expect(repository.getHouseMeterIds).not.toHaveBeenCalled();
    expect(repository.getMicrogridTimezone).not.toHaveBeenCalled();
    expect(readSiteNow.mock.calls[0][0].sources).toMatchObject({ gateways: [{ edgeId: EDGE }], meters: [] });
    // Asked for them, it reads them.
    const asked = reader();
    expect(await asked.siteReader.readSiteNow(MG, { meters: true })).toMatchObject({ status: "read", meterDeviceIds: ["d-house"] });
    expect(asked.repository.getHouseMeterIds).toHaveBeenCalledTimes(1);
  });

  it("answers no meters when their links or zone cannot be read, and still reads the rest of the site, logging no text", async () => {
    enabled.mockResolvedValue(true);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const links = reader({ linksError: true });
    expect(await links.siteReader.readSiteNow(MG, { meters: true })).toEqual({ status: "read", gatewayEdgeIds: [EDGE], meterDeviceIds: [], site: SITE });
    expect(links.readSiteNow.mock.calls[0][0].sources).toMatchObject({ gateways: [{ edgeId: EDGE }], battery: { id: "d-ess" }, meters: [] });
    expect(errors).toHaveBeenCalledWith("[metering] site read failed", { step: "meter_links", code: "METERING_UNAVAILABLE" });
    const zone = reader();
    zone.repository.getMicrogridTimezone.mockRejectedValue(new Error("zone read failed"));
    expect(await zone.siteReader.readSiteNow(MG)).toMatchObject({ status: "read", gatewayEdgeIds: [EDGE], meterDeviceIds: [] });
    expect(zone.repository.getHouseMeterIds).not.toHaveBeenCalled();
    // A backend that cannot be read still covers the gateways, with no meters.
    const down = reader({
      linksError: true,
      provider: {
        readSiteNow: async () => {
          throw new MeteringError("unreachable", "METERING_UNAVAILABLE", 503);
        },
      },
    });
    expect(await down.siteReader.readSiteNow(MG)).toEqual({ status: "unreadable", gatewayEdgeIds: [EDGE], meterDeviceIds: [] });
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/links read failed|zone read failed/);
  });

  it("reads the day in UTC for a microgrid with no zone stored, as the daily view does", async () => {
    enabled.mockResolvedValue(true);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 5, 22, 30));
    try {
      const { siteReader, repository } = reader({ timezone: null });
      await siteReader.readSiteNow(MG);
      expect(repository.getHouseMeterIds).toHaveBeenCalledWith(MG, "2026-01-05");
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers for no microgrid the run did not take, and reads nothing for it", async () => {
    enabled.mockResolvedValue(true);
    const { siteReader, repository } = reader();
    expect(await siteReader.readSiteNow("33333333-3333-4333-8333-333333333333")).toEqual({ status: "skipped", reason: "not_in_run" });
    expect(enabled).not.toHaveBeenCalled();
    expect(repository.getManagedDevices).not.toHaveBeenCalled();
  });

  it("skips a microgrid while Metering is off, a source with no present read, and one with no configured source", async () => {
    enabled.mockResolvedValue(false);
    expect(await reader().siteReader.readSiteNow(MG)).toEqual({ status: "skipped", reason: "metering_off" });

    enabled.mockResolvedValue(true);
    expect(await reader({ provider: { readSiteNow: undefined } }).siteReader.readSiteNow(MG)).toEqual({ status: "skipped", reason: "unsupported" });
    const unconfigured = reader({
      provider: {
        readSiteNow: async () => {
          throw new MeteringError("Metering provider is not configured for this microgrid", "METERING_CONFIGURATION", 503, {
            reason: "no_connection",
          });
        },
      },
    });
    expect(await unconfigured.siteReader.readSiteNow(MG)).toEqual({ status: "skipped", reason: "not_configured" });
  });

  describe("tells a microgrid with no connection set up from one whose connection MGM cannot use", () => {
    beforeEach(() => {
      enabled.mockResolvedValue(true);
      for (const name of PILOT_ENV) vi.stubEnv(name, "");
      vi.spyOn(console, "error").mockImplementation(() => {});
    });

    it("skips a microgrid no provider claims", async () => {
      const registry = new MeteringProviderFactories();
      expect(await reader({ registry }).siteReader.readSiteNow(MG)).toEqual({ status: "skipped", reason: "not_configured" });
    });

    it("skips a microgrid with no OpenEMS connection stored, and contacts no backend", async () => {
      getMicrogridEmsConfig.mockResolvedValue(null);
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      expect(await reader({ registry: openEmsRegistry() }).siteReader.readSiteNow(MG)).toEqual({ status: "skipped", reason: "not_configured" });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("skips a microgrid the OpenEMS client calls not configured (OPENEMS_NOT_CONFIGURED)", async () => {
      getMicrogridEmsConfig.mockRejectedValue(new OpenEmsError("no ems_type", "OPENEMS_NOT_CONFIGURED", 409));
      expect(await reader({ registry: openEmsRegistry() }).siteReader.readSiteNow(MG)).toEqual({ status: "skipped", reason: "not_configured" });
    });

    it("skips a fixture source registered without present values as one with no present read", async () => {
      const synthetic = `${SYNTHETIC_EDGE_ID_PREFIX}1`;
      const registry = new MeteringProviderFactories();
      registry.register("synthetic", () => new FixtureMeteringProvider([]), { supports: syntheticSupports });
      const syntheticDevices = devices.map((device) => ({ ...device, edgeOpenemsId: synthetic }));
      expect(await reader({ registry, edgeIds: [synthetic], devices: syntheticDevices }).siteReader.readSiteNow(MG)).toEqual({
        status: "skipped",
        reason: "unsupported",
      });
    });

    it("skips a microgrid the deployment's OpenEMS settings are not for, and fails one while those settings are incomplete", async () => {
      vi.stubEnv("MGM_OPENEMS_MICROGRID_ID", "44444444-4444-4444-8444-444444444444");
      vi.stubEnv("MGM_OPENEMS_URL", "https://openems.example.test");
      expect(await reader({ registry: openEmsRegistry() }).siteReader.readSiteNow(MG)).toEqual({ status: "skipped", reason: "not_configured" });
      expect(getMicrogridEmsConfig).not.toHaveBeenCalled();

      vi.stubEnv("MGM_OPENEMS_MICROGRID_ID", "");
      expect(await reader({ registry: openEmsRegistry() }).siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });
    });

    it("fails a microgrid whose stored backend URL MGM refuses, and contacts no backend", async () => {
      getMicrogridEmsConfig.mockResolvedValue({ type: "direct_url", url: "http://192.168.1.10:8079" });
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      expect(await reader({ registry: openEmsRegistry() }).siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("fails a microgrid whose stored Keycloak token endpoint MGM refuses, and contacts no endpoint", async () => {
      getMicrogridEmsConfig.mockImplementation(async () => ({
        type: "direct_url",
        url: "https://openems.example.test",
        token: await obtainKeycloakToken({ tokenUrl: "http://169.254.169.254/token", clientId: "mgm", clientSecret: "s" }),
      }));
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      expect(await reader({ registry: openEmsRegistry() }).siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("fails a microgrid whose stored connection MGM could not read", async () => {
      getMicrogridEmsConfig.mockRejectedValue(new OpenEmsError("Failed to read microgrid config", "OPENEMS_INVALID_CONFIG", 500));
      expect(await reader({ registry: openEmsRegistry() }).siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });
    });

    it("fails a microgrid two providers claim", async () => {
      const registry = new MeteringProviderFactories();
      registry.register("one", () => ({ getReadings: vi.fn(), readSiteNow: async () => SITE }));
      registry.register("two", () => ({ getReadings: vi.fn(), readSiteNow: async () => SITE }));
      expect(await reader({ registry }).siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });
    });

    it("fails a microgrid that mixes synthetic and real edges", async () => {
      const registry = openEmsRegistry();
      registry.register("synthetic", () => new FixtureMeteringProvider([]), { supports: syntheticSupports });
      expect(await reader({ registry, edgeIds: ["edge0", `${SYNTHETIC_EDGE_ID_PREFIX}1`] }).siteReader.readSiteNow(MG)).toEqual({
        status: "failed",
        reason: "unavailable",
      });
    });

    it("fails a configuration refusal that gives no reason, as a new one would", async () => {
      const unexplained = reader({
        provider: {
          readSiteNow: async () => {
            throw new MeteringError("some new configuration error", "METERING_CONFIGURATION", 503, { microgridId: MG });
          },
        },
      });
      expect(await unexplained.siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });
    });
  });

  it("answers a backend that cannot be read as unreadable, the gateways included, and logs no backend text", async () => {
    enabled.mockResolvedValue(true);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { siteReader } = reader({
      provider: {
        readSiteNow: async () => {
          throw new MeteringError("OpenEMS at https://backend.example.test did not answer", "METERING_UNAVAILABLE", 503);
        },
      },
    });
    expect(await siteReader.readSiteNow(MG)).toEqual({ status: "unreadable", gatewayEdgeIds: [EDGE], meterDeviceIds: ["d-house"] });
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/backend\.example/);
  });

  it("answers MGM's own failed reads as failed, and a read the job's time bound ended as time_bound", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    enabled.mockRejectedValue(new Error("state unreadable"));
    expect(await reader().siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });

    enabled.mockResolvedValue(true);
    expect(await reader({ edgesError: true }).siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });
    expect(await reader({ devicesError: true }).siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });

    const controller = new AbortController();
    const slow = reader({
      provider: {
        readSiteNow: async () => {
          controller.abort();
          throw new MeteringError("did not answer in time", "METERING_UNAVAILABLE", 503);
        },
      },
    });
    expect(await slow.siteReader.readSiteNow(MG, { signal: controller.signal })).toEqual({ status: "failed", reason: "time_bound" });
    expect(await slow.siteReader.readSiteNow(MG, { signal: controller.signal })).toEqual({ status: "failed", reason: "time_bound" });
  });

  it("answers a configuration MGM could not read (its database or a secret's decryption) or refuses (a stored URL) as failed, not as a site with no connection", async () => {
    enabled.mockResolvedValue(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const unreadable = reader({
      provider: {
        readSiteNow: async () => {
          throw new MeteringError("The OpenEMS connection for this microgrid is not set up correctly.", "METERING_CONFIGURATION", 500, {
            openemsCode: "OPENEMS_INVALID_CONFIG",
          });
        },
      },
    });
    expect(await unreadable.siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });
    const badUrl = reader({
      provider: {
        readSiteNow: async () => {
          throw new MeteringError("not set up correctly", "METERING_CONFIGURATION", 400, { openemsCode: "OPENEMS_INVALID_BACKEND_URL" });
        },
      },
    });
    expect(await badUrl.siteReader.readSiteNow(MG)).toEqual({ status: "failed", reason: "unavailable" });
  });

  it("answers time_bound when the signal ends during a step before the provider's read, without waiting for it", async () => {
    const hung = () => new Promise<never>(() => {});
    for (const stall of ["gate", "devices", "links", "select"] as const) {
      enabled.mockReset();
      enabled.mockImplementation(stall === "gate" ? hung : async () => true);
      const { siteReader, readSiteNow, repository } = reader(stall === "select" ? { select: hung } : {});
      if (stall === "devices") repository.getManagedDevices.mockImplementation(hung);
      if (stall === "links") repository.getHouseMeterIds.mockImplementation(hung);
      const controller = new AbortController();
      const answer = siteReader.readSiteNow(MG, { signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 0));
      controller.abort();
      expect(await answer, stall).toEqual({ status: "failed", reason: "time_bound" });
      expect(readSiteNow, stall).not.toHaveBeenCalled();
    }
  });
});
