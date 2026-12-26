/**
 * Lifecycle (docs/build/tutorial.md, steps 2 and 4): what a plugin registers
 * or provides goes when its fiber or its request's scope is disposed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { Context, type Fiber } from "cordis";
import {
  MeteringProvidersPlugin,
  getMgmRuntime,
  loadPlatformPlugins,
  requireActive,
  resetMgmRuntimeForTests,
} from "@/lib/runtime/root";
import { openOrganizationScope } from "@/lib/runtime/scope";
import type { MeteringProviderFactories } from "@/lib/runtime/services";
import { FLAT_RATE_PROVIDER } from "../flat-rate/provider";
import { flatRateMeteringPlugin } from "../flat-rate/provider-plugin";
import { USAGE_ESTIMATE_SERVICE, UsageEstimatePlugin } from "../flat-rate/usage-estimate-plugin";
import { composeUsageEstimate } from "./compose-usage-estimate";
import { MICROGRID_A, ORG_A, fakeClient, readRequest, servesVisibleMicrogrids } from "./fakes";

const FlatRate = flatRateMeteringPlugin({ kwhPerDay: 2.5, supports: servesVisibleMicrogrids });
const managerOfA = () => fakeClient({ userId: "user-a", organizationId: ORG_A, microgrids: [MICROGRID_A] });

let added: Fiber | null = null;

/** The root MGM runs, with the flat-rate source loaded beside the bundled ones. */
async function runtimeWithFlatRate() {
  const runtime = await getMgmRuntime();
  added = await requireActive(runtime.root.plugin(FlatRate), "example-flat-rate-metering");
  return runtime;
}

// The root these tests build is the one MGM runs, which also registers the
// synthetic metering source when this setting is on (src/lib/runtime/root.ts).
// Pinned off, so the tests give one answer whatever the shell exports.
beforeEach(() => {
  vi.stubEnv("MGM_METERING_FIXTURES", "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await added?.dispose();
  added = null;
  await resetMgmRuntimeForTests();
});

describe("lifecycle", () => {
  it("removes the source from the registry when the platform plugin's fiber is disposed", async () => {
    const root = new Context();
    const [registry, flatRate] = await loadPlatformPlugins(root, [MeteringProvidersPlugin, FlatRate]);
    const providers = root.get("meteringProviders") as MeteringProviderFactories;
    expect(providers.has(FLAT_RATE_PROVIDER)).toBe(true);

    await flatRate.dispose();
    expect(providers.has(FLAT_RATE_PROVIDER)).toBe(false);
    expect(providers.names()).toEqual([]);

    // The registry itself is a platform plugin's service, and goes the same way.
    await registry.dispose();
    expect(root.get("meteringProviders")).toBeUndefined();
  });

  it("ends the capability and removes its service when the request's scope is disposed", async () => {
    await runtimeWithFlatRate();
    const scope = await openOrganizationScope(
      { organizationId: ORG_A, userId: "user-a", roles: [], supabase: managerOfA() },
      { isolate: [USAGE_ESTIMATE_SERVICE] }
    );
    await scope.load(UsageEstimatePlugin);
    const estimate = scope.ctx.get(USAGE_ESTIMATE_SERVICE);
    await expect(estimate?.total(readRequest(MICROGRID_A))).resolves.toEqual({ totalKwh: 150, meters: 2 });

    await scope.dispose();

    // The service is gone from the scope, and a reference kept past the request refuses.
    expect(scope.ctx.get(USAGE_ESTIMATE_SERVICE)).toBeUndefined();
    expect(scope.ctx.get("mgmRequest")).toBeUndefined();
    await expect(estimate?.total(readRequest(MICROGRID_A))).rejects.toThrow(
      "The request this usage estimate was made for has ended"
    );
    // A disposed scope loads nothing more.
    await expect(scope.load(UsageEstimatePlugin)).rejects.toThrow("Request scope has been disposed");
  });

  it("leaves nothing of a request on the root once its composition is disposed", async () => {
    const runtime = await runtimeWithFlatRate();
    const before = runtime.root.registry.size;
    for (let i = 0; i < 5; i++) {
      const composed = await composeUsageEstimate({ supabase: managerOfA(), organizationId: ORG_A });
      if (!composed.ok) throw new Error(composed.message);
      try {
        await composed.data.estimate.total(readRequest(MICROGRID_A));
      } finally {
        await composed.data.dispose();
      }
    }
    expect(runtime.root.registry.size).toBe(before);
  });

  it("keeps Cordis out of the example's domain files, as ADR-001 keeps it out of a capability's", () => {
    for (const file of ["provider.ts", "usage-estimate.ts"]) {
      const source = readFileSync(path.resolve(__dirname, "..", "flat-rate", file), "utf8");
      expect(source, file).not.toMatch(/from\s+["']cordis["']/);
      expect(source, file).not.toMatch(/from\s+["']@\/lib\/runtime\//);
    }
  });
});
