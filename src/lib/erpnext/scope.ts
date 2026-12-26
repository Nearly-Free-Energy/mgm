import "server-only";

import type { Context } from "cordis";
import type { ErpnextCapabilityContract } from "./capability";
import type { ErpnextScope } from "./repository";
import type { ErpnextSyncContract } from "./sync";

declare module "cordis" {
  interface Context {
    erpnextScope?: ErpnextScope;
    erpnext?: ErpnextCapabilityContract;
    /** Provided into the erpnext-sync job's worker scope only (./compose.ts). */
    erpnextSync?: ErpnextSyncContract;
  }
}

export type CordisContext = Context;
