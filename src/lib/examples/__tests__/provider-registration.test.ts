/**
 * Provider registration and lookup by name (docs/build/tutorial.md, step 2).
 * The registry, the root loader and the OpenEMS registration are MGM's own;
 * only the database behind the clients is a stand-in (./fakes.ts).
 */
import { afterEach, describe, expect, it } from "vitest";
import { Context, type Fiber } from "cordis";
import { OpenEmsMeteringPlugin } from "@/lib/metering/providers-plugin";
import {
  MeteringProvidersPlugin,
  getMgmRuntime,
  loadPlatformPlugins,
  requireActive,
  resetMgmRuntimeForTests,
} from "@/lib/runtime/root";
import type { MeteringProviderFactories } from "@/lib/runtime/services";
import { FLAT_RATE_PROVIDER, FlatRateMeteringProvider } from "../flat-rate/provider";
import { flatRateMeteringPlugin } from "../flat-rate/provider-plugin";
import { MICROGRID_A, MICROGRID_B, ORG_A, fakeClient, readRequest, servesVisibleMicrogrids } from "./fakes";

const FlatRate = flatRateMeteringPlugin({ kwhPerDay: 2.5, supports: servesVisibleMicrogrids });
const managerOfA = fakeClient({ userId: "user-a", organizationId: ORG_A, microgrids: [MICROGRID_A] });

let fibers: Fiber[] = [];

async function rootWith(...plugins: Parameters<typeof loadPlatformPlugins>[1]) {
  const root = new Context();
  fibers = await loadPlatformPlugins(root, [MeteringProvidersPlugin, ...plugins]);
  return root.get("meteringProviders") as MeteringProviderFactories;
}

afterEach(async () => {
  for (const fiber of [...fibers].reverse()) await fiber.dispose();
  fibers = [];
  await resetMgmRuntimeForTests();
});

describe("provider registration and lookup by name", () => {
  it("registers the source under its name, and the registry builds it by that name", async () => {
    const providers = await rootWith(FlatRate);
    expect(providers.has(FLAT_RATE_PROVIDER)).toBe(true);
    expect(providers.names()).toEqual(["example-flat-rate"]);

    const provider = providers.create(FLAT_RATE_PROVIDER, managerOfA);
    expect(provider).toBeInstanceOf(FlatRateMeteringProvider);
    // 30 days of September at 2.5 kWh a day.
    await expect(provider.getReadings(readRequest(MICROGRID_A, ["meter-1"]))).resolves.toEqual([
      { deviceId: "meter-1", usageKwh: 75, startDate: "2026-09-01", endDate: "2026-09-30" },
    ]);
  });

  it("answers a name nothing registered with an error, never another source", async () => {
    const providers = await rootWith();
    expect(providers.has(FLAT_RATE_PROVIDER)).toBe(false);
    expect(() => providers.create(FLAT_RATE_PROVIDER, managerOfA)).toThrow(
      'Metering provider "example-flat-rate" is not registered'
    );
  });

  it("refuses a second registration of the same name, and unloads what the failed start had loaded", async () => {
    const root = new Context();
    await expect(
      loadPlatformPlugins(root, [MeteringProvidersPlugin, FlatRate, { ...FlatRate, name: "a-second-copy" }])
    ).rejects.toThrow('Metering provider "example-flat-rate" is already registered');
    expect(root.get("meteringProviders")).toBeUndefined();
  });

  it("is chosen for the microgrids its selector answers for, ahead of the OpenEMS fallback", async () => {
    const providers = await rootWith(OpenEmsMeteringPlugin, FlatRate);
    expect(providers.names()).toEqual(["openems", "example-flat-rate"]);
    await expect(providers.select(managerOfA, MICROGRID_A)).resolves.toBe("example-flat-rate");
    // A microgrid this person cannot see keeps the fallback.
    await expect(providers.select(managerOfA, MICROGRID_B)).resolves.toBe("openems");
  });

  it("serves a consumer that names no source: billing's forRequest reads from it unchanged", async () => {
    const providers = await rootWith(OpenEmsMeteringPlugin, FlatRate);
    const readings = await providers.forRequest(managerOfA).getReadings(readRequest(MICROGRID_A));
    expect(readings.map((reading) => reading.usageKwh)).toEqual([75, 75]);
  });

  it("registers beside the bundled sources on the root MGM runs, and leaves it as it was when unloaded", async () => {
    const runtime = await getMgmRuntime();
    // The bundled sources: "openems", and "synthetic" while MGM_METERING_FIXTURES is on.
    const bundled = runtime.meteringProviders.names();
    expect(bundled).toContain("openems");
    expect(bundled).not.toContain(FLAT_RATE_PROVIDER);
    const fiber = await requireActive(runtime.root.plugin(FlatRate), "example-flat-rate-metering");
    expect(runtime.meteringProviders.names()).toEqual([...bundled, "example-flat-rate"]);
    await fiber.dispose();
    expect(runtime.meteringProviders.names()).toEqual(bundled);
  });
});
