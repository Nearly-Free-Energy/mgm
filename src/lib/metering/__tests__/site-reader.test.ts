/**
 * Metering's site reader for Monitoring's scheduled check (../site-reader.ts;
 * RFC #454 § 4.1, § 4.9, § 5.1): it answers only for the microgrids the run
 * took, asks Metering's own state first, chooses the devices as the daily
 * operations view does, and tells a backend that cannot be read (an input)
 * from MGM's own failure, a source with nothing to read, and the job's time
 * bound. Never throws, and logs no backend's text.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const enabled = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<boolean>>());
vi.mock("@/lib/plugins/state", () => ({ isPluginEnabledForOrg: enabled }));

import { MeteringError } from "../errors";
import { createMeteringSiteReader } from "../site-reader";
import type { ManagedDevice } from "../repository";
import type { MeteringProvider, SiteNow, SiteNowRequest } from "../types";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MG = "11111111-1111-4111-8111-111111111111";
const EDGE = "22222222-2222-4222-8222-222222222222";
const SITE: SiteNow = { readAt: 1, gateways: [{ edgeId: EDGE, state: "online", at: 1 }], grid: {}, battery: {} };

const devices: ManagedDevice[] = [
  { id: "d-grid", name: "Grid", edgeId: EDGE, deviceType: "grid_meter", edgeOpenemsId: "edge0", componentId: "meter0" },
  { id: "d-ess", name: "Battery", edgeId: EDGE, deviceType: "battery", edgeOpenemsId: "edge0", componentId: "ess0" },
  { id: "d-house", name: "House", edgeId: EDGE, deviceType: "consumption_meter", edgeOpenemsId: "edge0", componentId: "meter5" },
];

function reader(o: { provider?: Partial<MeteringProvider>; select?: () => Promise<string>; edgesError?: boolean; devicesError?: boolean } = {}) {
  const readSiteNow = vi.fn(async (request: SiteNowRequest) => {
    void request;
    return SITE;
  });
  const provider: MeteringProvider = { getReadings: vi.fn(), readSiteNow, ...o.provider } as MeteringProvider;
  const providers = {
    select: vi.fn(o.select ?? (async () => "openems")),
    create: vi.fn(() => provider),
  };
  const client = {
    from: vi.fn(() => ({
      select: () => ({
        eq: async () =>
          o.edgesError ? { data: null, error: { message: "x" } } : { data: [{ id: EDGE, openems_edge_id: "edge0" }], error: null },
      }),
    })),
  };
  const repository = {
    getManagedDevices: vi.fn(async () => {
      if (o.devicesError) throw new MeteringError("devices read failed", "METERING_UNAVAILABLE", 503);
      return devices;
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

afterEach(() => {
  enabled.mockReset();
  vi.restoreAllMocks();
});

describe("the site reader", () => {
  it("reads the gateways and the devices the daily view chooses, with the caller's signal, through the microgrid's provider", async () => {
    enabled.mockResolvedValue(true);
    const { siteReader, readSiteNow, providers } = reader();
    const signal = new AbortController().signal;
    expect(await siteReader.readSiteNow(MG, { signal })).toEqual({ status: "read", gatewayEdgeIds: [EDGE], site: SITE });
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
      },
    });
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
          throw new MeteringError("Metering provider is not configured for this microgrid", "METERING_CONFIGURATION", 503);
        },
      },
    });
    expect(await unconfigured.siteReader.readSiteNow(MG)).toEqual({ status: "skipped", reason: "not_configured" });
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
    expect(await siteReader.readSiteNow(MG)).toEqual({ status: "unreadable", gatewayEdgeIds: [EDGE] });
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

  it("answers a configuration MGM could not read (its database or a secret's decryption) as failed, not as a site with no connection", async () => {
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
    expect(await badUrl.siteReader.readSiteNow(MG)).toEqual({ status: "skipped", reason: "not_configured" });
  });

  it("answers time_bound when the signal ends during a step before the provider's read, without waiting for it", async () => {
    const hung = () => new Promise<never>(() => {});
    for (const stall of ["gate", "devices", "select"] as const) {
      enabled.mockReset();
      enabled.mockImplementation(stall === "gate" ? hung : async () => true);
      const { siteReader, readSiteNow, repository } = reader(stall === "select" ? { select: hung } : {});
      if (stall === "devices") repository.getManagedDevices.mockImplementation(hung);
      const controller = new AbortController();
      const answer = siteReader.readSiteNow(MG, { signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 0));
      controller.abort();
      expect(await answer, stall).toEqual({ status: "failed", reason: "time_bound" });
      expect(readSiteNow, stall).not.toHaveBeenCalled();
    }
  });
});
