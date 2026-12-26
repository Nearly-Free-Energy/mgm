import "server-only";

import type { Context } from "cordis";
import type {
  MeteringCapabilityContract,
  MeteringScope,
} from "./repository";
import type { MeteringRegistry } from "./registry";
import type { MeteringSiteReader } from "./site-reader";

declare module "cordis" {
  interface Context {
    meteringScope?: MeteringScope;
    meteringRegistry?: MeteringRegistry;
    metering?: MeteringCapabilityContract;
    /** Provided into the monitoring-evaluate job's worker scope only (./compose.ts). */
    meteringSiteReader?: MeteringSiteReader;
  }
}

export type CordisContext = Context;
