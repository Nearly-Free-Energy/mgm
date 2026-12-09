import "server-only";

import type { Context } from "cordis";
import type { NotifyingCapabilityContract } from "./capability";
import type { NotifyingScope } from "./repository";

declare module "cordis" {
  interface Context {
    notifyingScope?: NotifyingScope;
    notifying?: NotifyingCapabilityContract;
  }
}

export type CordisContext = Context;
