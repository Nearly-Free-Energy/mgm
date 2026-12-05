/**
 * composeTenantApp — the tenant app capability for one signed-in tenant's
 * request about one of their units, on the MGM Cordis runtime (RFC mgm#197
 * § 3, docs/cordis-runtime.md).
 *
 * Authorization is the tenant's own: authorizeTenant settles the session
 * with getUser(), finds the caller's tenant row for the unit and reads the
 * unit with `fn_tenant_home`. Staff rows do not reach a unit here. The
 * plugin gate is then asked about the unit's organization, and a disabled
 * tenant app refuses every call, reads included. The caller disposes the
 * composition in `finally`.
 *
 * Privileged through TenantAppPlugin: its usage source reads the unit's
 * edges and builds the microgrid's metering provider, which decrypts the
 * stored OpenEMS credential, on the service role
 * (infrastructure/usage-source.ts). composeTenantApp loads it only after
 * authorizeTenant and the gate; anything else that loads TenantAppPlugin
 * must authorize the unit the same way first.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { TENANT_APP_PLUGIN_NAME, TENANT_APP_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { callerOf } from "@/lib/runtime/caller";
import { checkGate, type GateDecision } from "@/lib/runtime/gate";
import { SCOPE_TENANT, TENANT } from "@/lib/roles";
import { authorizeTenant, openOrganizationScope } from "@/lib/runtime/scope";
import "@/lib/runtime/services";
import { TenantAppCapability } from "./capability";
import { createSupabaseTenantAppRepository } from "./infrastructure/supabase-repository";
import { createTenantUsageSource } from "./infrastructure/usage-source";
import "./scope";
import {
  tenantAppFailure,
  type TenantAppCapabilityContract,
  type TenantAppRepository,
  type TenantAppResult,
  type TenantAppScope,
  type TenantUnit,
} from "./types";

export type TenantAppComposition = {
  scope: TenantAppScope;
  tenantApp: TenantAppCapabilityContract;
  dispose(): Promise<void>;
};

export { TENANT_APP_PLUGIN_NAME, TENANT_APP_PLUGIN_VERSION };

export type TenantAppPluginConfig = {
  repository: TenantAppRepository;
  /** The unit authorizeTenant read for this request. */
  unit: TenantUnit;
  /** The clock the capability reads "today" from; tests fix it. */
  now?: () => number;
};

/**
 * The tenant app capability plugin, loaded per request. Unloading it (when
 * the request's scope is disposed) deactivates the capability.
 *
 * It is the only capability plugin built for a scope whose
 * `mgmRequest.organizationId` is not organization access, and it loads only
 * into one: the request's audience must be "tenant" (composeTenantApp opens
 * it so), and every other capability plugin refuses such a request
 * (requireOrganizationAudience). It reads only the request's user and
 * client and the unit authorizeTenant read, and checks that the unit is in
 * that organization. Its usage source reads on the service role for that
 * unit's microgrid, so whatever loads it must have authorized the unit as
 * composeTenantApp does.
 */
export const TenantAppPlugin = {
  name: TENANT_APP_PLUGIN_NAME,
  // meteringProviders: the root registry the usage source builds the unit's
  // microgrid provider from. No metering capability plugin loads into this
  // scope (requireOrganizationAudience refuses it), so the usage source asks
  // the metering gate itself before each read.
  inject: ["mgmRequest", "meteringProviders"],
  apply(ctx: Context, config: TenantAppPluginConfig) {
    const request = ctx.mgmRequest;
    if (request.audience !== "tenant") throw new Error("The tenant app acts only for a tenant's request");
    if (!request.userId) throw new Error("The tenant app requires an authenticated user");
    if (request.organizationId !== config.unit.organizationId) {
      throw new Error("The tenant app's unit is not in the request's organization");
    }
    const scope: TenantAppScope = {
      tenantId: config.unit.tenantId,
      organizationId: request.organizationId,
      userId: request.userId,
      unit: config.unit,
    };
    let active = true;
    // Builds nothing yet: the source reads only when a usage view asks it,
    // and only for the unit authorizeTenant read.
    const usage = createTenantUsageSource({
      supabase: request.supabase,
      unit: config.unit,
      providers: ctx.meteringProviders,
    });
    const capability = new TenantAppCapability(
      config.repository,
      scope,
      () => active,
      config.now,
      usage
    );
    ctx.provide("tenantAppScope", scope);
    ctx.provide("tenantApp", capability);
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<TenantAppPluginConfig>;

export async function composeTenantApp(options: {
  supabase: SupabaseClient;
  /** The unit (a `tenants.id`) the request is about. */
  tenantId: string;
  /** The clock the capability reads "today" from; tests fix it. */
  now?: () => number;
}): Promise<TenantAppResult<TenantAppComposition>> {
  const access = await authorizeTenant(options.supabase, options.tenantId);
  if (!access.ok) {
    switch (access.reason) {
      case "invalid_tenant":
        return tenantAppFailure({
          status: 400,
          code: "tenant_app_invalid_tenant",
          message: "Invalid tenant id — expected UUID.",
          field: "tenant_id",
        });
      case "unauthenticated":
        return tenantAppFailure({
          status: 401,
          code: "tenant_app_unauthenticated",
          message: "Authentication required.",
        });
      case "forbidden":
        return tenantAppFailure({
          status: 403,
          code: "tenant_app_forbidden",
          message: "Not authorized to view this unit.",
          reason: "forbidden",
        });
      case "unavailable":
        return tenantAppFailure({
          status: 503,
          code: "tenant_app_unavailable",
          message: "Could not read this unit. Retry the request.",
        });
    }
  }

  // The gate itself, asked as a write on the unit's organization, as the GUI
  // host asks it whether a plugin is live (pluginGate in
  // gui/host/server/gate-state.ts): a read alone always passes the gate,
  // and a disabled tenant app must refuse reads too. So the 409 and 503 and
  // their copy are the gate's own. The state is read with the tenant's own
  // client through `mgm_plugin_enabled_for_org`, which answers any signed-in
  // caller, tenant-only accounts included, about any organization, and
  // counts a missing tenant-app row as off; if it starts checking the
  // caller's organization access, every tenant is refused here with 503.
  // resolveTargetOrganization (@/lib/runtime/gate) returns an organization
  // target's id unchecked, so for a tenant this id is trusted only because
  // it came from `fn_tenant_home` in authorizeTenant; never pass an id taken
  // from the request here.
  let decision: GateDecision;
  try {
    decision = await checkGate(options.supabase, {
      plugin: TENANT_APP_PLUGIN_NAME,
      target: { kind: "organization", id: access.unit.organizationId },
      method: "GET",
      // A read, asked as a write: the gate decides only writes and passes
      // every read (GateRequest.access in @/lib/runtime/gate), and the tenant
      // app's reads must be refused while it is off. If the gate starts
      // deciding reads, this can say "read".
      access: "write",
    });
  } catch (error) {
    return compositionFailed(error);
  }
  if (!decision.ok) {
    return tenantAppFailure({
      status: decision.status,
      code: decision.code,
      message: decision.message,
    });
  }

  // An organization scope for a person who may hold no access to that
  // organization: its id is only the unit's, and its roles are only the
  // caller's tenant rows, so a manager who rents carries no staff row into
  // it. It is opened with the "tenant" audience, so the community-management,
  // metering, billing, payments and billing-review plugins, which treat
  // mgmRequest.organizationId and roles as organization access, refuse to
  // load into it (requireOrganizationAudience), and TenantAppPlugin loads
  // into nothing else. The composition also hands out no ctx or load; keep
  // it that way.
  let requestScope: Awaited<ReturnType<typeof openOrganizationScope>> | null = null;
  try {
    requestScope = await openOrganizationScope(
      {
        organizationId: access.unit.organizationId,
        userId: access.user.id,
        roles: access.roles.filter((row) => row.role === TENANT && row.scope_type === SCOPE_TENANT),
        supabase: options.supabase,
      },
      { audience: "tenant" }
    );
    const agent = callerOf(options.supabase).kind === "agent";
    await requestScope.load(TenantAppPlugin, {
      // An agent client, the person's own assistant, reads its meters by
      // component id, never by name (decided on #302): its token runs as
      // mgm_agent, which is not granted devices.name (20261130110000). It
      // reads no billed month either (#239): ADR-007 decision 7 keeps
      // billing figures from an assistant, and mgm_agent is not granted
      // fn_tenant_billed_month (20261205120000).
      repository: createSupabaseTenantAppRepository(options.supabase, {
        meterLabels: agent ? "component" : "name",
        bills: agent ? "withheld" : "read",
      }),
      unit: access.unit,
      now: options.now,
    });
    const tenantApp = requestScope.ctx.get("tenantApp");
    const scope = requestScope.ctx.get("tenantAppScope");
    if (!tenantApp || !scope) {
      throw new Error("Tenant app capability did not register");
    }
    const opened = requestScope;
    return {
      ok: true,
      data: { scope, tenantApp, dispose: () => opened.dispose() },
    };
  } catch (error) {
    await requestScope?.dispose();
    return compositionFailed(error);
  }
}

function compositionFailed(error: unknown) {
  return tenantAppFailure({
    status: 500,
    code: "tenant_app_composition_failed",
    message:
      error instanceof Error
        ? `Could not compose the tenant app: ${error.message}`
        : "Could not compose the tenant app.",
  });
}
