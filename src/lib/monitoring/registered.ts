/**
 * The root's registered detectors, for Monitoring's surface (MON 6, #473):
 * the rules page and the monitoring.checking watcher decide whether the
 * scheduled check runs any detector on a microgrid (./rules-on.ts) from the
 * same registry the monitoring-evaluate job plans with (its route passes
 * `runtime.monitoringDetectors`, and composeMonitoring hands the capability
 * the same root service), so a detector a plugin registers into the root
 * counts on both sides. Read from the runtime root at call time, never at
 * module load, since the root loads the plugin that contributes the
 * surface, as Notifying's surface reads its topics (../notifying/registered.ts).
 */
import "server-only";

import { getMgmRuntime } from "@/lib/runtime/root";
import type { Detector } from "./types";

export async function registeredDetectors(): Promise<Detector<unknown>[]> {
  return (await getMgmRuntime()).monitoringDetectors.list();
}
