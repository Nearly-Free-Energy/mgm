import "server-only";

import type { Context } from "cordis";
import type { ErpnextCapabilityContract } from "./capability";
import type { ErpnextScope } from "./repository";

declare module "cordis" {
  interface Context {
    erpnextScope?: ErpnextScope;
    erpnext?: ErpnextCapabilityContract;
  }
}

export type CordisContext = Context;
