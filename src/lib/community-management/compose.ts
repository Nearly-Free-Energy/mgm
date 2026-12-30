/**
 * composeCommunityManagement — the community-management capability for one
 * authenticated, organization-scoped request on the MGM Cordis runtime
 * (docs/cordis-runtime.md).
 *
 * The caller must dispose the composition in `finally`. Disposal unloads the
 * capability plugin and marks the capability inactive, so a retained
 * reference cannot write after its request ends.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { COMMUNITY_MANAGEMENT_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { authorizeOrganization, openOrganizationScope } from "@/lib/runtime/scope";
import { requireOrganizationAudience } from "@/lib/runtime/services";
import { ERPNEXT_SYNC_JOB } from "@/lib/runtime/worker-jobs";
import { CommunityManagementCapability } from "./capability";
import type { CustomerAccountReader } from "./customer-accounts";
import { createCustomerAccountReader } from "./infrastructure/customer-account-reader";
import { createOrganizationMicrogridReader } from "./infrastructure/organization-microgrid-reader";
import type { OrganizationMicrogridReader } from "./organization-microgrids";
import { createSupabaseCommunityRepository } from "./infrastructure/supabase-repository";
import "./scope";
import {
  communityFailure,
  type CommunityManagementCapabilityContract,
  type CommunityManagementResult,
  type OrganizationScope,
} from "./types";

export type CommunityManagementComposition = {
  scope: OrganizationScope;
  communityManagement: CommunityManagementCapabilityContract;
  dispose(): Promise<void>;
};

export const COMMUNITY_MANAGEMENT_PLUGIN_NAME = "community-management";
export { COMMUNITY_MANAGEMENT_PLUGIN_VERSION };

/** Customer accounts bound to the scope's organization, answering only while the scope lasts. */
function scopedCustomerAccounts(reader: CustomerAccountReader, isActive: () => boolean): CustomerAccountReader {
  return {
    async get(tenantIds, options) {
      if (!isActive()) throw new Error("The customer accounts' scope has ended");
      return reader.get(tenantIds, options);
    },
  };
}

/** The organization's microgrids, answering only while the scope lasts. */
function scopedOrganizationMicrogrids(
  reader: OrganizationMicrogridReader,
  isActive: () => boolean
): OrganizationMicrogridReader {
  return {
    async list(options) {
      if (!isActive()) throw new Error("The organization microgrids' scope has ended");
      return reader.list(options);
    },
  };
}

export type CommunityManagementPluginConfig = {
  /**
   * In an organization's request: provide the contracts alone, not the
   * capability. A plugin that reads community management only through its
   * contracts (ERPNext's pages, RFC #494 § 3.2) loads it so.
   */
  contractsOnly?: boolean;
};

/**
 * The community-management capability plugin, loaded per request.
 *
 * Its contracts are two narrow readers, bound to the scope's organization
 * and client, each filtering to the organization inside its one query and
 * checking it again on the result: `customerAccounts`
 * (./customer-accounts.ts) and, in an organization's request,
 * `organizationMicrogrids` (./organization-microgrids.ts). They are
 * provided into every organization's request, and with `contractsOnly`
 * nothing else is: no capability and no `organizationScope`. The person's
 * own client reads them, so row-level security holds beside the filter.
 *
 * In a worker scope it loads only for the ERPNext plugin's job
 * (ERPNEXT_SYNC_JOB, RFC #494 § 3.2), and there it provides one narrow
 * service, `customerAccounts`, bound to the scope's organization and client
 * (the job's service client, which reads past row-level security, so the
 * reader filters to the organization itself), and nothing else: the
 * capability, which needs a person, is not provided into a worker scope.
 * Any other worker job is refused by requireOrganizationAudience. If another
 * job needs community management, give it its own narrow service and name
 * the job here.
 */
export const CommunityManagementPlugin = {
  name: COMMUNITY_MANAGEMENT_PLUGIN_NAME,
  inject: ["mgmRequest"],
  apply(ctx: Context, config: CommunityManagementPluginConfig) {
    const request = ctx.mgmRequest;
    requireOrganizationAudience(request, "Community management", { workerJobs: [ERPNEXT_SYNC_JOB] });
    let readable = true;
    ctx.effect(() => () => {
      readable = false;
    });
    ctx.provide(
      "customerAccounts",
      scopedCustomerAccounts(
        createCustomerAccountReader({ client: request.supabase, organizationId: request.organizationId }),
        () => readable
      )
    );
    if (request.audience === "worker") return;
    ctx.provide(
      "organizationMicrogrids",
      scopedOrganizationMicrogrids(
        createOrganizationMicrogridReader({ client: request.supabase, organizationId: request.organizationId }),
        () => readable
      )
    );
    if (config.contractsOnly) return;
    if (!request.userId) {
      throw new Error("Community management requires an authenticated user");
    }
    const scope: OrganizationScope = {
      organizationId: request.organizationId,
      userId: request.userId,
      roles: request.roles,
    };
    let active = true;
    // The capability consumes the repository interface — never the raw
    // client. Query, auth-plumbing, and RLS details stay behind the
    // infrastructure boundary.
    const capability = new CommunityManagementCapability(
      createSupabaseCommunityRepository(request.supabase),
      scope,
      () => active
    );
    ctx.provide("organizationScope", scope);
    ctx.provide("communityManagement", capability);
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<CommunityManagementPluginConfig>;

export async function composeCommunityManagement(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<CommunityManagementResult<CommunityManagementComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) {
    if (access.reason === "invalid_org") {
      return communityFailure({
        status: 400,
        code: "community_invalid_org",
        message: "Invalid organization id — expected UUID.",
        field: "org_id",
      });
    }
    if (access.reason === "unauthenticated") {
      return communityFailure({
        status: 401,
        code: "community_unauthenticated",
        message: "Authentication required.",
      });
    }
    return communityFailure({
      status: 403,
      code: "community_forbidden",
      message: "Not authorized to act on this organization.",
      reason: "forbidden",
    });
  }

  // Read through `isPluginEnabledForOrg`, as `MgmGate.check` does, not
  // `isCommunityManagementEnabled`: supabase-js resolves a failed read as
  // `{ error }` rather than rejecting, which that helper reads as disabled
  // (409) and this call throws on. So an unreadable state fails closed with
  // the gate's 503 code and copy, before any scope opens. Each write
  // re-checks with the same codes and copy (`requireCommunityPlugin` in
  // operations/shared.ts). If the gate's read, code or copy changes, change
  // them here and there too.
  let enabled: boolean;
  try {
    enabled = await isPluginEnabledForOrg(
      options.supabase,
      options.organizationId,
      COMMUNITY_MANAGEMENT_PLUGIN_NAME
    );
  } catch {
    return communityFailure({
      status: 503,
      code: "community_management_gate_unavailable",
      message:
        "Could not verify whether Community management is enabled. Retry the request.",
    });
  }
  if (!enabled) {
    return communityFailure({
      status: 409,
      code: "community_management_disabled",
      message:
        "Community management is disabled for this organization. Enable it in Settings → Plugins; existing records are preserved.",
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
    await requestScope.load(CommunityManagementPlugin, {});
    const communityManagement = requestScope.ctx.get("communityManagement");
    const scope = requestScope.ctx.get("organizationScope");
    if (!communityManagement || !scope) {
      throw new Error("Community management capability did not register");
    }
    const opened = requestScope;
    return {
      ok: true,
      data: { scope, communityManagement, dispose: () => opened.dispose() },
    };
  } catch (error) {
    await requestScope?.dispose();
    return communityFailure({
      status: 500,
      code: "community_composition_failed",
      message:
        error instanceof Error
          ? `Could not compose community management: ${error.message}`
          : "Could not compose community management.",
    });
  }
}
