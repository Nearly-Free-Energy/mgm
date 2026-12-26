import "server-only";

import type { Context } from "cordis";
import type { CustomerAccountReader } from "./customer-accounts";
import type { OrganizationMicrogridReader } from "./organization-microgrids";
import type { CommunityManagementCapabilityContract } from "./types";
import type { OrganizationScope } from "./types";

declare module "cordis" {
  interface Context {
    organizationScope?: OrganizationScope;
    communityManagement?: CommunityManagementCapabilityContract;
    /** Provided into an organization's request and the erpnext-sync job's worker scope (./compose.ts). */
    customerAccounts?: CustomerAccountReader;
    /** Provided into an organization's request only (./compose.ts). */
    organizationMicrogrids?: OrganizationMicrogridReader;
  }
}

export type { OrganizationScope };

// Referenced so the Cordis Context import is not elided before module
// augmentation is evaluated by bundlers that drop type-only imports.
export type CordisContext = Context;
