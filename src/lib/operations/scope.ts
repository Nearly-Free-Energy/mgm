import "server-only";

import type { Context } from "cordis";
import type { OperationsCapabilityContract, OperationsScope } from "./repository";

declare module "cordis" {
  interface Context {
    operationsScope?: OperationsScope;
    operations?: OperationsCapabilityContract;
  }
}

export type CordisContext = Context;
