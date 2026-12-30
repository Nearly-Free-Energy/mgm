import { afterEach, describe, expect, it, vi } from "vitest";
import { Context, type Fiber } from "cordis";
import { loadPlatformPlugins, MeteringProvidersPlugin } from "@/lib/runtime/root";
import { OpenEmsMeteringPlugin } from "../../providers-plugin";
import type { MeteringProviderFactories } from "@/lib/runtime/services";
import { MeteringError } from "../../errors";
import type { DeviceEnergySeriesRequest, SiteSamplesRequest } from "../../types";
import { DEMO_EDGE_ID, DEMO_METERS, DEMO_PERIOD } from "../demo-dataset";
import { generateDemoReadings } from "../demo-readings";
import { generateDeviceEnergySeries } from "../meter-energy";
import { generateSiteSamples } from "../site-samples";
import {
  FixtureMeteringPlugin,
  SYNTHETIC_EDGE_ID_PREFIX,
  SYNTHETIC_PROVIDER_NAME,
  syntheticSupports,
} from "../plugin";

const MICROGRID = "660e8400-e29b-41d4-a716-446655440000";

let fibers: Fiber[] = [];

async function load(): Promise<{ providers: MeteringProviderFactories; fixture: Fiber }> {
  const root = new Context();
  fibers = await loadPlatformPlugins(root, [MeteringProvidersPlugin, FixtureMeteringPlugin]);
  return { providers: root.get("meteringProviders") as MeteringProviderFactories, fixture: fibers[1] };
}

/** A client whose edges read answers `result`, recording the microgrid asked for. */
function edgesClient(result: { data: { openems_edge_id: string }[] | null; error: unknown }) {
  const eq = vi.fn(async () => result);
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { client: { from } as never, from, select, eq };
}

const rows = (...ids: string[]) => ({ data: ids.map((openems_edge_id) => ({ openems_edge_id })), error: null });

afterEach(async () => {
  for (const fiber of fibers.reverse()) await fiber.dispose();
  fibers = [];
  vi.unstubAllEnvs();
});

describe("FixtureMeteringPlugin", () => {
  it.each([["unset", undefined], ["0", "0"], ["off", "off"], ["an invalid value", "maybe"]])(
    "registers nothing when MGM_METERING_FIXTURES is %s",
    async (_label, value) => {
      vi.stubEnv("MGM_METERING_FIXTURES", value);
      const { providers } = await load();
      expect(providers.names()).toEqual([]);
    }
  );

  it("registers the synthetic provider, with its selector, when the setting is on", async () => {
    vi.stubEnv("MGM_METERING_FIXTURES", "on");
    const { providers } = await load();
    expect(providers.names()).toEqual([SYNTHETIC_PROVIDER_NAME]);
    expect(SYNTHETIC_PROVIDER_NAME).toBe("synthetic");

    const { client } = edgesClient(rows(`${SYNTHETIC_EDGE_ID_PREFIX}001`));
    expect(await providers.select(client, MICROGRID)).toBe("synthetic");
  });

  it("builds a synthetic provider that generates the seeded samples", async () => {
    vi.stubEnv("MGM_METERING_FIXTURES", "1");
    const { providers } = await load();
    const provider = providers.create("synthetic", {} as never);
    expect(provider.synthetic).toBe(true);
    const device = { id: "battery", edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}001`, componentId: "ess0" };
    const request: SiteSamplesRequest = {
      microgridId: MICROGRID,
      sources: { battery: device, gridMeter: null, load: null, pv: null, houseMeters: [], houseMetersUnreadable: 0 },
      startDate: "2026-11-01",
      endDate: "2026-11-02",
      timezone: "Africa/Kampala",
      resolutionMinutes: 5,
    };
    expect(await provider.getSiteSamples?.(request)).toEqual(generateSiteSamples(request));
    // Billing readings exist only for the demonstration meters: any other
    // meter on a synthetic edge is an error, never zero.
    const period = { microgridId: MICROGRID, startDate: DEMO_PERIOD.startDate, endDate: DEMO_PERIOD.endDate, timezone: DEMO_PERIOD.timezone };
    await expect(
      provider.getReadings({ ...period, devices: [{ id: "m1", edgeOpenemsId: DEMO_EDGE_ID, componentId: "meter1" }] })
    ).rejects.toMatchObject({ code: "METERING_INVALID_DATA", statusCode: 400 });
    const demoRequest = {
      ...period,
      devices: DEMO_METERS.map((meter, i) => ({ id: `d${i}`, edgeOpenemsId: DEMO_EDGE_ID, componentId: meter.componentId })),
    };
    expect(await provider.getReadings(demoRequest)).toEqual(
      generateDemoReadings(demoRequest, { nowMs: Date.now() })
    );
  });

  it("builds a synthetic provider that gives a period no usage until its last day has ended", async () => {
    vi.stubEnv("MGM_METERING_FIXTURES", "on");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { providers } = await load();
      const provider = providers.create("synthetic", {} as never);
      const request = {
        microgridId: MICROGRID,
        startDate: "2026-12-01",
        endDate: "2026-12-31",
        timezone: "Africa/Kampala",
        devices: [{ id: "d0", edgeOpenemsId: DEMO_EDGE_ID, componentId: DEMO_METERS[0].componentId }],
      };
      // 14:30 in Kampala on 30 December: the period ends tomorrow.
      vi.setSystemTime(new Date("2026-12-30T11:30:00Z"));
      expect((await provider.getReadings(request))[0].usageKwh).toBeNull();
      // Midnight in Kampala, 1 January. The same provider, the clock read again.
      vi.setSystemTime(new Date("2026-12-31T21:00:00Z"));
      expect((await provider.getReadings(request))[0].usageKwh).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds a synthetic provider that generates each meter's energy, today only up to now", async () => {
    vi.stubEnv("MGM_METERING_FIXTURES", "on");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 14:30 in Kampala.
      vi.setSystemTime(new Date("2026-11-18T11:30:00Z"));
      const { providers } = await load();
      const provider = providers.create("synthetic", {} as never);
      expect(provider.getDeviceEnergySeries).toBeTypeOf("function");
      const request: DeviceEnergySeriesRequest = {
        microgridId: MICROGRID,
        devices: [{ id: "house-1", edgeOpenemsId: `${SYNTHETIC_EDGE_ID_PREFIX}001`, componentId: "meter1" }],
        startDate: "2026-11-18",
        endDate: "2026-11-18",
        resolution: "hour",
        timezone: "Africa/Kampala",
      };
      const series = await provider.getDeviceEnergySeries!(request);
      expect(series).toEqual(generateDeviceEnergySeries(request, { nowMs: Date.now() }));
      // From 15:00 on, nothing has been counted yet.
      expect(series.kwh["house-1"].slice(15).every((value) => value === null)).toBe(true);

      // A request that carries the caller's clock is read at it, not at the
      // system's: 12:30, so from 13:00 on nothing has been counted.
      const atNoon = { ...request, nowMs: Date.parse("2026-11-18T09:30:00Z") };
      const earlier = await provider.getDeviceEnergySeries!(atNoon);
      expect(earlier).toEqual(generateDeviceEnergySeries(request, { nowMs: atNoon.nowMs }));
      expect(earlier.kwh["house-1"][12]).not.toBeNull();
      expect(earlier.kwh["house-1"].slice(13).every((value) => value === null)).toBe(true);
      expect(earlier).not.toEqual(series);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is selected by a microgrid's edges beside the OpenEMS fallback", async () => {
    vi.stubEnv("MGM_METERING_FIXTURES", "on");
    const root = new Context();
    fibers = await loadPlatformPlugins(root, [MeteringProvidersPlugin, OpenEmsMeteringPlugin, FixtureMeteringPlugin]);
    const providers = root.get("meteringProviders") as MeteringProviderFactories;
    const select = (result: ReturnType<typeof rows>) => providers.select(edgesClient(result).client, MICROGRID);

    expect(await select(rows("SYNTHETIC-EDGE-001"))).toBe("synthetic");
    expect(await select(rows("edge0"))).toBe("openems");
    expect(await select(rows())).toBe("openems");
    await expect(select(rows("SYNTHETIC-EDGE-001", "edge0"))).rejects.toMatchObject({ statusCode: 409 });
  });

  it("removes the registration when its fiber unloads", async () => {
    vi.stubEnv("MGM_METERING_FIXTURES", "on");
    const { providers, fixture } = await load();
    await fixture.dispose();
    expect(providers.names()).toEqual([]);
  });
});

describe("syntheticSupports", () => {
  it("reads the microgrid's edge ids through the caller's client", async () => {
    const { client, from, select, eq } = edgesClient(rows());
    await syntheticSupports(client, MICROGRID);
    expect(from).toHaveBeenCalledWith("edges");
    expect(select).toHaveBeenCalledWith("openems_edge_id");
    expect(eq).toHaveBeenCalledWith("microgrid_id", MICROGRID);
  });

  it("serves a microgrid whose edges are all synthetic", async () => {
    const { client } = edgesClient(rows("SYNTHETIC-EDGE-001", "SYNTHETIC-EDGE-002"));
    expect(await syntheticSupports(client, MICROGRID)).toBe(true);
  });

  it.each([
    ["no edges", rows()],
    ["only real edges", rows("edge0", "edge1")],
    ["a lower-case look-alike", rows("synthetic-edge-001")],
  ])("leaves a microgrid with %s to its own provider", async (_label, result) => {
    const { client } = edgesClient(result);
    expect(await syntheticSupports(client, MICROGRID)).toBe(false);
  });

  it("refuses a microgrid that mixes synthetic and real edges with 409", async () => {
    const { client } = edgesClient(rows("SYNTHETIC-EDGE-001", "edge0"));
    const error = await syntheticSupports(client, MICROGRID).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MeteringError);
    expect(error).toMatchObject({ code: "METERING_CONFIGURATION", statusCode: 409 });
    expect((error as Error).message).toMatch(/mixes synthetic and real edges/);
  });

  it("answers 503 when the edges cannot be read", async () => {
    const { client } = edgesClient({ data: null, error: { message: "boom" } });
    const error = await syntheticSupports(client, MICROGRID).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MeteringError);
    // A transient code, so the Operations page offers another try rather than OpenEMS setup.
    expect(error).toMatchObject({ code: "METERING_UNAVAILABLE", statusCode: 503 });
    expect((error as Error).message).not.toContain("boom");
  });
});
