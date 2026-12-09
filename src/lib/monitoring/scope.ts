import "server-only";

import type { Context } from "cordis";
import type { MonitoringCapabilityContract, MonitoringScope } from "./repository";
import type { MonitoringWorkerContract } from "./worker";

declare module "cordis" {
  interface Context {
    monitoringScope?: MonitoringScope;
    monitoring?: MonitoringCapabilityContract;
    /** Provided into the monitoring-evaluate job's worker scope only (./compose.ts). */
    monitoringWorker?: MonitoringWorkerContract;
  }
}

export type CordisContext = Context;
