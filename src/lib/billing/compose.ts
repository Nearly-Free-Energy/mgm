/**
 * composeBilling — the billing capability for one authenticated,
 * organization-scoped request on the MGM Cordis runtime (issue #5,
 * docs/cordis-runtime.md).
 *
 * The caller selects no provider and supplies no credentials. The billing
 * plugin injects the root `meteringProviders` registry and binds the OpenEMS
 * source to the caller's client — billing never constructs a vendor client
 * itself. The caller disposes the composition in `finally`.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { BILLING_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { authorizeOrganization, openOrganizationScope } from "@/lib/runtime/scope";
import { requireOrganizationAudience } from "@/lib/runtime/services";
import { ERPNEXT_SYNC_JOB } from "@/lib/runtime/worker-jobs";
import { BillingCapability } from "./capability";
import { createIssuedInvoiceReader } from "./infrastructure/issued-invoice-reader";
import type { IssuedInvoiceReader } from "./issued-invoices";
import { createSupabaseBillingRepository } from "./infrastructure/supabase-repository";
import { isRunGenerationFatal, runGenerationFor } from "./generate";
import "./scope";
import {
  billingFailure,
  type BillingCapabilityContract,
  type BillingGeneration,
  type BillingRepository,
  type BillingResult,
  type BillingScope,
} from "./repository";

export type BillingComposition = {
  scope: BillingScope;
  billing: BillingCapabilityContract;
  dispose(): Promise<void>;
};

export type { BillingResult } from "./repository";

export const BILLING_PLUGIN_NAME = "billing";
export { BILLING_PLUGIN_VERSION };

export type BillingPluginConfig = {
  /** The person's repository; required in an organization's request unless `contractsOnly`, unused in a worker's. */
  repository?: BillingRepository;
  /**
   * In an organization's request: provide the contract alone, not the
   * capability. A plugin that reads billing only through its contract
   * (ERPNext's pages, RFC #494 § 3.2) loads it so.
   */
  contractsOnly?: boolean;
};

/**
 * Billing's issued invoices bound to one organization and the scope's
 * client, answering only while the scope lasts.
 */
function scopedIssuedInvoices(reader: IssuedInvoiceReader, isActive: () => boolean): IssuedInvoiceReader {
  const check = () => {
    if (!isActive()) throw new Error("The issued invoices' scope has ended");
  };
  return {
    async list(query) {
      check();
      return reader.list(query);
    },
    async get(ids) {
      check();
      return reader.get(ids);
    },
  };
}

/**
 * The billing capability plugin, loaded per request.
 *
 * Its contract is one narrow reader, `issuedInvoices` (./issued-invoices.ts),
 * bound to the scope's organization and client, filtering to the
 * organization inside its one query and checking it again on the result.
 * It is provided into every organization's request, and with
 * `contractsOnly` nothing else is: no capability and no `billingScope`. The
 * person's own client reads it, so row-level security holds beside the
 * filter.
 *
 * In a worker scope it loads only for the ERPNext plugin's job
 * (ERPNEXT_SYNC_JOB, RFC #494 § 3.2), and there it provides that reader
 * alone, bound to the scope's organization and client (the job's service
 * client, which reads past row-level security, so the reader filters to the
 * organization itself): the capability, which needs a person, is not
 * provided into a worker scope. Any other worker job is refused by
 * requireOrganizationAudience. If another job needs billing, give it its
 * own narrow service and name the job here.
 */
export const BillingPlugin = {
  name: BILLING_PLUGIN_NAME,
  inject: ["mgmRequest", "meteringProviders"],
  apply(ctx: Context, config: BillingPluginConfig) {
    const request = ctx.mgmRequest;
    requireOrganizationAudience(request, "Billing", { workerJobs: [ERPNEXT_SYNC_JOB] });
    let readable = true;
    ctx.effect(() => () => {
      readable = false;
    });
    ctx.provide(
      "issuedInvoices",
      scopedIssuedInvoices(
        createIssuedInvoiceReader({ client: request.supabase, organizationId: request.organizationId }),
        () => readable
      )
    );
    if (request.audience === "worker" || config.contractsOnly) return;
    if (!request.userId) throw new Error("Billing requires an authenticated user");
    if (!config.repository) throw new Error("Billing in an organization's request needs its repository");
    const scope: BillingScope = {
      organizationId: request.organizationId,
      userId: request.userId,
      roles: request.roles,
    };
    const meteringProviders = ctx.meteringProviders;
    let active = true;
    // The bill engine stays behind the generation delegate: the capability
    // validates scope and plugin state, then delegates. The metering source
    // is resolved from the root registry once per generation run.
    const generation: BillingGeneration = {
      async run(input) {
        const out = await runGenerationFor({
          supabase: request.supabase,
          periodId: input.periodId,
          tenantIds: input.tenantIds,
          manualReadings: input.manualReadings,
          revertToEdgeTenantIds: input.revertToEdgeTenantIds,
          mode: input.mode,
          actorUserId: input.actorUserId,
          expectedBill: input.expectedBill,
          guardExistingBills: input.guardExistingBills,
          newBillOnly: input.newBillOnly,
          meteringProvider: meteringProviders.forRequest(request.supabase),
          requireEffectiveDatedAssignments: true,
          allowUsageOnlyReadings: true,
        });
        if (isRunGenerationFatal(out)) return out;
        return { results: out.results };
      },
    };
    const capability = new BillingCapability(
      config.repository,
      scope,
      generation,
      () => active
    );
    ctx.provide("billingScope", scope);
    ctx.provide("billing", capability);
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<BillingPluginConfig>;

export async function composeBilling(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<BillingResult<BillingComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) {
    if (access.reason === "invalid_org") {
      return billingFailure({
        status: 400,
        code: "billing_invalid_org",
        message: "Invalid organization id — expected UUID.",
        field: "org_id",
      });
    }
    if (access.reason === "unauthenticated") {
      return billingFailure({
        status: 401,
        code: "billing_unauthenticated",
        message: "Authentication required.",
      });
    }
    return billingFailure({
      status: 403,
      code: "billing_forbidden",
      message: "Not authorized to act on this organization.",
      reason: "forbidden",
    });
  }

  const repository = createSupabaseBillingRepository(options.supabase);
  // Read through `isPluginEnabledForOrg`, as `MgmGate.check` does, not
  // `isBillingEnabled`: supabase-js resolves a failed read as `{ error }`
  // rather than rejecting, which that helper reads as disabled (409) and
  // this call throws on. So an unreadable state fails closed with the
  // gate's 503 code and copy, before any scope opens. Each write re-checks
  // with the same codes and copy (`requirePlugin` in capability.ts). If the
  // gate's read, code or copy changes, change them here and there too.
  let enabled: boolean;
  try {
    enabled = await isPluginEnabledForOrg(
      options.supabase,
      options.organizationId,
      BILLING_PLUGIN_NAME
    );
  } catch {
    return billingFailure({
      status: 503,
      code: "billing_gate_unavailable",
      message: "Could not verify whether Billing is enabled. Retry the request.",
    });
  }
  if (!enabled) {
    return billingFailure({
      status: 409,
      code: "billing_disabled",
      message:
        "Billing is disabled for this organization. Enable it in Settings → Plugins; tariffs, periods, bills, and payment history are preserved.",
    });
  }

  let requestScope: Awaited<ReturnType<typeof openOrganizationScope>> | null = null;
  try {
    requestScope = await openOrganizationScope({
      organizationId: options.organizationId,
      userId: access.user.id,
      roles: access.roles,
      supabase: options.supabase,
    });
    await requestScope.load(BillingPlugin, { repository });
    const billing = requestScope.ctx.get("billing");
    const scope = requestScope.ctx.get("billingScope");
    if (!billing || !scope) {
      throw new Error("Billing capability did not register");
    }
    const opened = requestScope;
    return {
      ok: true,
      data: { scope, billing, dispose: () => opened.dispose() },
    };
  } catch (error) {
    await requestScope?.dispose();
    return billingFailure({
      status: 500,
      code: "billing_composition_failed",
      message:
        error instanceof Error
          ? `Could not compose billing: ${error.message}`
          : "Could not compose billing.",
    });
  }
}
