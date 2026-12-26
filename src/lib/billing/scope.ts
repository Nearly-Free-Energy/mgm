import "server-only";

import type { Context } from "cordis";
import type { IssuedInvoiceReader } from "./issued-invoices";
import type { BillingCapabilityContract, BillingScope } from "./repository";

declare module "cordis" {
  interface Context {
    billingScope?: BillingScope;
    billing?: BillingCapabilityContract;
    /** Provided into an organization's request and the erpnext-sync job's worker scope (./compose.ts). */
    issuedInvoices?: IssuedInvoiceReader;
  }
}

export type CordisContext = Context;
