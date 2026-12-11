import "server-only";

import type { Context } from "cordis";
import type { MonitoringCapabilityContract, MonitoringScope } from "./repository";

declare module "cordis" {
  interface Context {
    monitoringScope?: MonitoringScope;
    monitoring?: MonitoringCapabilityContract;
  }
}

export type CordisContext = Context;
