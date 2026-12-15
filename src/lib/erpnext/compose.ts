/**
 * composeErpnext — the ERPNext capability for one authenticated,
 * organization-scoped request on the MGM Cordis runtime (RFC #494 § 4.3,
 * § 14 amendment 10; docs/cordis-runtime.md).
 *
 * Built the way composeNotifying is: `authorizeOrganization` first (it asks
 * Supabase Auth about the session, so nothing beyond the person's own RLS
 * client runs before a `getUser()`-backed check), then the plugin gate's
 * read, then one scope in which the capability loads. It refuses while the
 * plugin is off, so it is in COMPOSERS in
 * src/lib/runtime/__tests__/route-surface.test.ts: a call to it gates a
 * write route. The caller disposes the composition in `finally`.
 *
 * Only after those checks does it make the service store
 * (./infrastructure/connection-secret.ts), which decrypts the connection's
 * secret and records a test's result on the service role; the store builds
 * its client on its first call, which the capability makes only after
 * reading the connection with the person's own client. If the order here
 * changes, revisit src/lib/__tests__/service-role-session-check.test.ts,
 * which lists this composer as a session check.
 *
 * ERPNext's plugin loads into an organization's request and, by name,
 * into the erpnext-sync job's worker scope only (requireOrganizationAudience,
 * RFC #494 § 4.4): there it provides `erpnextSync` (./sync.ts), the job's
 * steps bound to the scope's organization, and not the capability, which
 * needs a person.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ERPNEXT_PLUGIN_NAME, ERPNEXT_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { authorizeOrganization, openOrganizationScope } from "@/lib/runtime/scope";
import { requireOrganizationAudience } from "@/lib/runtime/services";
import { ERPNEXT_SYNC_JOB } from "@/lib/runtime/worker-jobs";
import { ErpnextCapability, type ErpnextCapabilityContract, type ErpnextClientFactory } from "./capability";
import { createServiceRoleErpnextStore } from "./infrastructure/connection-secret";
import { createSupabaseErpnextRepository } from "./infrastructure/supabase-repository";
import {
  erpnextDisabled,
  erpnextFailure,
  erpnextGateUnavailable,
  type ErpnextFailure,
  type ErpnextResult,
} from "./refusals";
import type { ErpnextRepository, ErpnextScope, ErpnextServiceStore } from "./repository";
import { ErpnextSync } from "./sync";
import type { ErpnextSyncRepository } from "./sync-repository";
import "./scope";

export { ERPNEXT_PLUGIN_NAME, ERPNEXT_PLUGIN_VERSION };

export type ErpnextComposition = {
  scope: ErpnextScope;
  erpnext: ErpnextCapabilityContract;
  dispose(): Promise<void>;
};

export type ErpnextPluginConfig = {
  /** The person's repository, on their own client; required in an organization's request. */
  repository?: ErpnextRepository;
  /** The service store composeErpnext makes after authorizing the person; required in an organization's request. */
  service?: ErpnextServiceStore;
  /** For tests: the client the connection test calls the books with. */
  makeClient?: ErpnextClientFactory;
  /**
   * In the erpnext-sync job's worker scope only: the job's repository, on
   * the route's service client with the leased worker and run.
   */
  sync?: { repository: ErpnextSyncRepository };
};

/**
 * The ERPNext capability plugin. Loaded into a request scope; unloads (and
 * deactivates the capability) when the request's `mgmRequest` goes away. It
 * trusts `organizationId`, `userId` and `roles` as organization access its
 * composer authorized, so it refuses any other audience first.
 */
export const ErpnextPlugin = {
  name: ERPNEXT_PLUGIN_NAME,
  inject: ["mgmRequest"],
  apply(ctx: Context, config: ErpnextPluginConfig) {
    const request = ctx.mgmRequest;
    requireOrganizationAudience(request, "ERPNext", { workerJobs: [ERPNEXT_SYNC_JOB] });
    if (request.audience === "worker") {
      if (!config.sync) throw new Error("ERPNext in a worker scope needs the job's repository");
      let running = true;
      ctx.provide("erpnextSync", new ErpnextSync(config.sync.repository, request.organizationId, () => running));
      ctx.effect(() => () => {
        running = false;
      });
      return;
    }
    if (!request.userId) throw new Error("ERPNext requires an authenticated user");
    if (!config.repository || !config.service) {
      throw new Error("ERPNext in an organization's request needs its repository and service store");
    }
    const scope: ErpnextScope = {
      organizationId: request.organizationId,
      userId: request.userId,
      roles: request.roles,
    };
    let active = true;
    ctx.provide("erpnextScope", scope);
    ctx.provide(
      "erpnext",
      new ErpnextCapability(config.repository, config.service, scope, () => active, config.makeClient)
    );
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<ErpnextPluginConfig>;

function accessFailure(reason: "invalid_org" | "unauthenticated" | "forbidden"): ErpnextFailure {
  if (reason === "invalid_org") {
    return erpnextFailure({
      status: 400,
      code: "erpnext_invalid_org",
      message: "Invalid organization id — expected UUID.",
      field: "org_id",
    });
  }
  if (reason === "unauthenticated") {
    return erpnextFailure({ status: 401, code: "erpnext_unauthenticated", message: "Authentication required." });
  }
  return erpnextFailure({
    status: 403,
    code: "erpnext_forbidden",
    message: "Not authorized to act on this organization.",
  });
}

export async function composeErpnext(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<ErpnextResult<ErpnextComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) return accessFailure(access.reason);

  // Read through `isPluginEnabledForOrg`, as `MgmGate.check` does, so an
  // unreadable state is the gate's 503, never its 409, before any scope
  // opens. The capability reads it again before each write with the same
  // codes and copy (`requirePlugin` in capability.ts). If the gate's read,
  // codes or copy change, change them here and there too.
  let enabled: boolean;
  try {
    enabled = await isPluginEnabledForOrg(options.supabase, options.organizationId, ERPNEXT_PLUGIN_NAME);
  } catch {
    return erpnextGateUnavailable();
  }
  if (!enabled) return erpnextDisabled();

  let requestScope: Awaited<ReturnType<typeof openOrganizationScope>> | null = null;
  try {
    requestScope = await openOrganizationScope({
      organizationId: options.organizationId,
      userId: access.user.id,
      roles: access.roles,
      supabase: options.supabase,
    });
    await requestScope.load(ErpnextPlugin, {
      repository: createSupabaseErpnextRepository(options.supabase),
      service: createServiceRoleErpnextStore(),
    });
    const erpnext = requestScope.ctx.get("erpnext");
    const scope = requestScope.ctx.get("erpnextScope");
    if (!erpnext || !scope) throw new Error("ERPNext capability did not register");
    const opened = requestScope;
    return { ok: true, data: { scope, erpnext, dispose: () => opened.dispose() } };
  } catch (error) {
    await requestScope?.dispose();
    // A fixed message, with only the error's name logged: what a plugin or
    // the database threw while loading can carry text that is not the
    // caller's to read.
    console.error("MGM erpnext composition failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
    return erpnextFailure({
      status: 500,
      code: "erpnext_composition_failed",
      message: "Could not compose ERPNext.",
    });
  }
}
