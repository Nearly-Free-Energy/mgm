/**
 * The surface's detectors are the runtime root's (MON 6, #473): the rules
 * page and the monitoring.checking watcher read `monitoringDetectors`, the
 * registry the monitoring-evaluate job plans with, so a detector registered
 * into the root counts on both sides.
 */
import { afterEach, describe, expect, it } from "vitest";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { gatewayOffline } from "../detectors/gateway-offline";
import { registeredDetectors } from "../registered";
import type { Detector } from "../types";

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("registeredDetectors", () => {
  it("lists the root's monitoringDetectors, a detector registered there later included", async () => {
    const runtime = await getMgmRuntime();
    expect(await registeredDetectors()).toEqual(runtime.monitoringDetectors.list());
    const extra = { ...gatewayOffline, name: "registered-test" } as Detector<unknown>;
    const remove = runtime.monitoringDetectors.register(extra);
    try {
      expect(await registeredDetectors()).toContain(extra);
    } finally {
      remove();
    }
    expect(await registeredDetectors()).not.toContain(extra);
  });
});
