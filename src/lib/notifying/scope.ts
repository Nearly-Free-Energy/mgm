import "server-only";

import type { Context } from "cordis";
import type { NotifyingCapabilityContract } from "./capability";
import type { NotifyingDeliveryContract } from "./delivery";
import type { NotifyingScope } from "./repository";

declare module "cordis" {
  interface Context {
    notifyingScope?: NotifyingScope;
    notifying?: NotifyingCapabilityContract;
    /** In a worker scope of the notifying-deliver job only (./compose.ts). */
    notifyingDelivery?: NotifyingDeliveryContract;
  }
}

export type CordisContext = Context;
