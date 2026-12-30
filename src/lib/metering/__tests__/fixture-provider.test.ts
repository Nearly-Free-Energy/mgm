import { describe, expect, it, vi } from "vitest";
import {
  FixtureMeteringProvider,
  SYNTHETIC_EDGE_ID_PREFIX,
  isSyntheticEdgeId,
} from "../fixture-provider";
import { generateDeviceEnergySeries } from "../fixture/meter-energy";
import { generateSiteSamples } from "../fixture/site-samples";
import { MeteringError } from "../errors";
import type { DeviceEnergySeriesRequest, SiteNow, SiteNowRequest, SiteSamplesRequest } from "../types";

const request = {
  microgridId: "microgrid-1",
  devices: [
    { id: "device-1", edgeOpenemsId: "edge-1", componentId: "meter-1" },
  ],
  startDate: "2026-09-01",
  endDate: "2026-09-30",
  timezone: "Africa/Kampala",
};

describe("FixtureMeteringProvider", () => {
  it("returns deterministic device readings for the exact period window", async () => {
    const provider = new FixtureMeteringProvider([
      { ...request, deviceId: "device-1", usageKwh: 12.345 },
    ]);

    await expect(provider.getReadings(request)).resolves.toEqual([
      {
        deviceId: "device-1",
        usageKwh: 12.345,
        startDate: request.startDate,
        endDate: request.endDate,
      },
    ]);
  });

  it("fails explicitly for an omitted reading instead of returning zero", async () => {
    const provider = new FixtureMeteringProvider([]);
    await expect(provider.getReadings(request)).rejects.toMatchObject({
      code: "METERING_INVALID_DATA",
      statusCode: 400,
    });
  });

  it("marks itself synthetic", () => {
    expect(new FixtureMeteringProvider([]).synthetic).toBe(true);
  });

  describe("with a readings generator", () => {
    const synthetic = {
      ...request,
      devices: [{ id: "device-1", edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}1`, componentId: "meter-1" }],
    };

    it("answers from the generator for devices on synthetic edges", async () => {
      const readings = vi.fn(() => [
        { deviceId: "device-1", usageKwh: null, startDate: request.startDate, endDate: request.endDate },
      ]);
      const provider = new FixtureMeteringProvider([], { readings });
      await expect(provider.getReadings(synthetic)).resolves.toEqual([
        { deviceId: "device-1", usageKwh: null, startDate: request.startDate, endDate: request.endDate },
      ]);
      expect(readings).toHaveBeenCalledWith(synthetic);
    });

    it("refuses a device on a real edge before generating anything", async () => {
      const readings = vi.fn(() => []);
      const provider = new FixtureMeteringProvider([], { readings });
      await expect(
        provider.getReadings({ ...synthetic, devices: [...synthetic.devices, ...request.devices] })
      ).rejects.toMatchObject({ code: "METERING_INVALID_DATA", statusCode: 400 });
      expect(readings).not.toHaveBeenCalled();
    });
  });
});

describe("the reserved edge id prefix", () => {
  it("is SYNTHETIC-EDGE-, matched exactly and at the start", () => {
    expect(SYNTHETIC_EDGE_ID_PREFIX).toBe("SYNTHETIC-EDGE-");
    expect(isSyntheticEdgeId("SYNTHETIC-EDGE-1")).toBe(true);
    for (const id of ["SYNTHETIC-1", "SYNTHETIC-EDGEX1", "synthetic-edge-1", "X-SYNTHETIC-EDGE-1", "edge0"]) {
      expect(isSyntheticEdgeId(id), id).toBe(false);
    }
  });
});

describe("FixtureMeteringProvider.getSiteSamples", () => {
  const synthetic = (id: string) => ({
    id,
    edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}001`,
    componentId: id,
  });
  const siteRequest = (overrides: Partial<SiteSamplesRequest["sources"]> = {}): SiteSamplesRequest => ({
    microgridId: "microgrid-1",
    sources: {
      battery: synthetic("battery"),
      gridMeter: synthetic("grid"),
      load: null,
      pv: null,
      houseMeters: [synthetic("house")],
      houseMetersUnreadable: 0,
      ...overrides,
    },
    startDate: "2026-09-01",
    endDate: "2026-09-02",
    timezone: "Africa/Kampala",
    resolutionMinutes: 5,
  });
  const generating = new FixtureMeteringProvider([], {
    siteSamples: (r) => generateSiteSamples(r),
  });

  it("generates samples for devices on synthetic edges", async () => {
    const samples = await generating.getSiteSamples(siteRequest());
    expect(samples).toEqual(generateSiteSamples(siteRequest()));
    expect(samples.timestamps).toHaveLength(2 * 288);
  });

  it("does not count unreadable timestamps: it generates its own instants", async () => {
    const samples = await generating.getSiteSamples(siteRequest());
    expect(samples).not.toHaveProperty("unreadableTimestamps");
  });

  it.each([
    ["the battery", { battery: { id: "battery", edgeOpenemsId: "edge0", componentId: "ess0" } }],
    ["the grid meter", { gridMeter: { id: "grid", edgeOpenemsId: "synthetic-edge-1", componentId: "meter0" } }],
    ["a house meter", { houseMeters: [{ id: "house", edgeOpenemsId: "X-SYNTHETIC-EDGE-1", componentId: "meter1" }] }],
    ["the solar source", { pv: { id: "pv", edgeOpenemsId: "edge0", componentId: "meter3" } }],
    [
      "a house meter after the first",
      { houseMeters: [synthetic("house"), { id: "house-2", edgeOpenemsId: "SYNTHETIC-1", componentId: "meter4" }] },
    ],
  ])("refuses when %s is not on a synthetic edge", async (_, sources) => {
    const generator = vi.fn();
    const provider = new FixtureMeteringProvider([], { siteSamples: generator });
    await expect(provider.getSiteSamples(siteRequest(sources))).rejects.toMatchObject({
      code: "METERING_INVALID_DATA",
      statusCode: 400,
    });
    expect(generator).not.toHaveBeenCalled();
  });

  it("answers 503 without a generator", async () => {
    await expect(new FixtureMeteringProvider([]).getSiteSamples(siteRequest())).rejects.toMatchObject({
      code: "METERING_CONFIGURATION",
      statusCode: 503,
    });
  });

  it("checks the prefix before reporting a missing generator", async () => {
    await expect(
      new FixtureMeteringProvider([]).getSiteSamples(
        siteRequest({ load: { id: "load", edgeOpenemsId: "edge0", componentId: "meter2" } })
      )
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe("FixtureMeteringProvider.getDeviceEnergySeries", () => {
  const synthetic = (id: string) => ({
    id,
    edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}001`,
    componentId: `meter-${id}`,
  });
  const seriesRequest = (overrides: Partial<DeviceEnergySeriesRequest> = {}): DeviceEnergySeriesRequest => ({
    microgridId: "microgrid-1",
    devices: [synthetic("house-1"), synthetic("house-2")],
    startDate: "2026-09-01",
    endDate: "2026-09-30",
    resolution: "day",
    timezone: "Africa/Kampala",
    ...overrides,
  });
  const generating = new FixtureMeteringProvider([], {
    energySeries: (r) => generateDeviceEnergySeries(r),
  });

  it("generates the series for devices on synthetic edges", async () => {
    const series = await generating.getDeviceEnergySeries(seriesRequest());
    expect(series).toEqual(generateDeviceEnergySeries(seriesRequest()));
    expect(series.buckets).toHaveLength(30);
    expect(Object.keys(series.kwh)).toEqual(["house-1", "house-2"]);
  });

  it.each([
    ["a real edge", { id: "house-3", edgeOpenemsId: "edge0", componentId: "meter0" }],
    ["a lower-case look-alike", { id: "house-3", edgeOpenemsId: "synthetic-edge-1", componentId: "meter0" }],
    ["no edge at all", { id: "house-3", edgeOpenemsId: "", componentId: "meter0" }],
  ])("refuses a device on %s, so it never stands in for a real meter", async (_label, real) => {
    const generator = vi.fn();
    const provider = new FixtureMeteringProvider([], { energySeries: generator });
    await expect(
      provider.getDeviceEnergySeries(seriesRequest({ devices: [synthetic("house-1"), real] }))
    ).rejects.toMatchObject({ code: "METERING_INVALID_DATA", statusCode: 400 });
    expect(generator).not.toHaveBeenCalled();
  });

  it("answers 503 without a generator", async () => {
    await expect(new FixtureMeteringProvider([]).getDeviceEnergySeries(seriesRequest())).rejects.toMatchObject({
      code: "METERING_CONFIGURATION",
      statusCode: 503,
    });
  });

  it.each([
    ["an end before the start", { startDate: "2026-09-30", endDate: "2026-09-01" }],
    ["more hours than a week", { resolution: "hour" as const }],
    ["a malformed date", { startDate: "2026-9-01" }],
  ])("refuses %s with the same 400 as the OpenEMS provider, before generating", async (_label, overrides) => {
    const generator = vi.fn();
    const provider = new FixtureMeteringProvider([], { energySeries: generator });
    await expect(provider.getDeviceEnergySeries(seriesRequest(overrides))).rejects.toMatchObject({
      code: "METERING_INVALID_DATA",
      statusCode: 400,
    });
    expect(generator).not.toHaveBeenCalled();
  });
});

describe("FixtureMeteringProvider.readSiteNow", () => {
  const AT = Date.UTC(2026, 0, 5, 9, 0);
  const sources = {
    gateways: [
      { edgeId: "gw-1", edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}1` },
      { edgeId: "gw-2", edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}2` },
    ],
    battery: { id: "battery-1", edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}1`, componentId: "ess0" },
    gridMeter: { id: "grid-1", edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}1`, componentId: "meter0" },
    meters: [{ id: "house-1", edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}1`, componentId: "meter5" }],
  };
  const nowRequest = (overrides: Partial<SiteNowRequest["sources"]> = {}): SiteNowRequest => ({
    microgridId: "microgrid-1",
    sources: { ...sources, ...overrides },
  });

  it.each<[string, SiteNow]>([
    [
      "a site with every value",
      {
        readAt: AT,
        gateways: [
          { edgeId: "gw-1", state: "online", at: AT },
          { edgeId: "gw-2", state: "online", at: AT },
        ],
        grid: { l1: { value: 230, at: AT }, l2: { value: 231, at: AT }, l3: { value: 229, at: AT } },
        battery: {
          socPct: { value: 70, at: AT },
          voltageV: { value: 52, at: AT },
          powerW: { value: 400, at: AT, direction: "discharging" },
        },
        meters: [{ deviceId: "house-1", voltageV: { value: 228, at: AT } }],
      },
    ],
    [
      "a disabled battery, whose values are absent, not zero",
      { readAt: AT, gateways: [{ edgeId: "gw-1", state: "online", at: AT }], grid: { l1: { value: 230, at: AT } }, battery: {}, meters: [{ deviceId: "house-1" }] },
    ],
    [
      "an offline gateway",
      { readAt: AT, gateways: [{ edgeId: "gw-1", state: "offline", at: AT }], grid: {}, battery: {}, meters: [{ deviceId: "house-1" }] },
    ],
  ])("gives %s as its generator gives it", async (_label, site) => {
    const generator = vi.fn(() => site);
    const provider = new FixtureMeteringProvider([], { siteNow: generator });
    const now = await provider.readSiteNow(nowRequest());
    expect(now).toEqual(site);
    expect(generator).toHaveBeenCalledWith(nowRequest());
  });

  it("passes on a backend that cannot be read", async () => {
    const provider = new FixtureMeteringProvider([], {
      siteNow: () => {
        throw new MeteringError("unreachable", "METERING_UNAVAILABLE", 503);
      },
    });
    await expect(provider.readSiteNow(nowRequest())).rejects.toMatchObject({ code: "METERING_UNAVAILABLE" });
  });

  it.each([
    ["a gateway", { gateways: [{ edgeId: "gw-real", edgeOpenemsId: "edge0" }] }],
    ["a battery", { battery: { id: "battery-real", edgeOpenemsId: "edge0", componentId: "ess0" } }],
    ["a grid meter", { gridMeter: { id: "grid-real", edgeOpenemsId: "edge0", componentId: "meter0" } }],
    ["a meter", { meters: [{ id: "house-real", edgeOpenemsId: "edge0", componentId: "meter5" }] }],
  ])("refuses %s on a real edge, so it never stands in for a real site", async (_label, overrides) => {
    const generator = vi.fn();
    const provider = new FixtureMeteringProvider([], { siteNow: generator });
    await expect(provider.readSiteNow(nowRequest(overrides))).rejects.toMatchObject({
      code: "METERING_INVALID_DATA",
      statusCode: 400,
    });
    expect(generator).not.toHaveBeenCalled();
  });

  it("answers 503 without a generator", async () => {
    await expect(new FixtureMeteringProvider([]).readSiteNow(nowRequest())).rejects.toMatchObject({
      code: "METERING_CONFIGURATION",
      statusCode: 503,
    });
  });
});
