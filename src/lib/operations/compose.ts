/**
 * composeOperations — the operations capability for one authenticated,
 * organization-scoped request on the MGM Cordis runtime (#133 A2-11,
 * docs/cordis-runtime.md).
 *
 * Built the way composeMetering is: `authorizeOrganization` first (it asks
 * Supabase Auth about the session, so nothing beyond the person's own RLS
 * client runs before a `getUser()`-backed check), then the plugin gate, then
 * one scope in which the capability loads. The caller supplies no provider
 * and no credentials; the capture step reads through metering's capability,
 * loaded into the same scope, whose providers come from the root registry.
 * The caller disposes the composition in `finally`.
 *
 * No state outlives the request: an investigation lives in the database, and
 * the next step composes again (ADR-007 decision 2).
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MeteringPlugin } from "@/lib/metering/compose";
import { createSupabaseMeteringRepository } from "@/lib/metering/infrastructure/supabase-repository";
import { OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { authorizeOrganization, openOrganizationScope } from "@/lib/runtime/scope";
import { requireOrganizationAudience } from "@/lib/runtime/services";
import { OperationsCapability, type SiteDayCapturer } from "./capability";
import { operationsDisabled, operationsGateUnavailable } from "./errors";
import { createSupabaseOperationsRepository } from "./infrastructure/supabase-repository";
import "./scope";
import {
  operationsFailure,
  type OperationsCapabilityContract,
  type OperationsRepository,
  type OperationsResult,
  type OperationsScope,
} from "./repository";

export type OperationsComposition = {
  scope: OperationsScope;
  operations: OperationsCapabilityContract;
  dispose(): Promise<void>;
};

export type { OperationsResult } from "./repository";

export const OPERATIONS_PLUGIN_NAME = "operations";
export { OPERATIONS_PLUGIN_VERSION };

export type OperationsPluginConfig = {
  repository: OperationsRepository;
  /** Metering's capability, loaded into the same scope: the one source of a day's evidence. */
  metering: SiteDayCapturer;
};

/**
 * The operations capability plugin. Loaded into a request scope; unloads (and
 * deactivates the capability) when the request's `mgmRequest` goes away. It
 * trusts `organizationId` and `roles` as organization access its composer
 * authorized, so it refuses any other audience first.
 */
export const OperationsPlugin = {
  name: OPERATIONS_PLUGIN_NAME,
  inject: ["mgmRequest"],
  apply(ctx: Context, config: OperationsPluginConfig) {
    const request = ctx.mgmRequest;
    requireOrganizationAudience(request, "Operations");
    if (!request.userId) throw new Error("Operations requires an authenticated user");
    const scope: OperationsScope = {
      organizationId: request.organizationId,
      userId: request.userId,
      roles: request.roles,
    };
    let active = true;
    const capability = new OperationsCapability(
      config.repository,
      scope,
      config.metering,
      () => active
    );
    ctx.provide("operationsScope", scope);
    ctx.provide("operations", capability);
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<OperationsPluginConfig>;

export async function composeOperations(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<OperationsResult<OperationsComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) {
    if (access.reason === "invalid_org") {
      return operationsFailure({
        status: 400,
        code: "operations_invalid_org",
        message: "Invalid organization id — expected UUID.",
        field: "org_id",
      });
    }
    if (access.reason === "unauthenticated") {
      return operationsFailure({
        status: 401,
        code: "operations_unauthenticated",
        message: "Authentication required.",
      });
    }
    return operationsFailure({
      status: 403,
      code: "operations_forbidden",
      message: "Not authorized to act on this organization.",
      reason: "forbidden",
    });
  }

  const repository = createSupabaseOperationsRepository(options.supabase);
  // Read through `isPluginEnabledForOrg`, as `MgmGate.check` does, not
  // `isOperationsEnabled`-style helpers that read a failed query as off:
  // supabase-js resolves a failed read as `{ error }` rather than rejecting.
  // So an unreadable state is the gate's 503, never its 409, before any scope
  // opens. Each writing step reads it again with the same codes and copy
  // (`requirePlugin` in capability.ts). If the gate's read, codes or copy
  // change, change them here and there too. The refusal covers reads as well
  // as writes, as composeMetering's does: a stored investigation stays
  // readable while the plugin is off in the database (evidence § 10), but not
  // through this composer; a reader of stored evidence that must work while
  // the plugin is off needs a composer of its own.
  let enabled: boolean;
  try {
    enabled = await isPluginEnabledForOrg(
      options.supabase,
      options.organizationId,
      OPERATIONS_PLUGIN_NAME
    );
  } catch {
    return operationsGateUnavailable();
  }
  if (!enabled) return operationsDisabled();

  let requestScope: Awaited<ReturnType<typeof openOrganizationScope>> | null = null;
  try {
    requestScope = await openOrganizationScope({
      organizationId: options.organizationId,
      userId: access.user.id,
      roles: access.roles,
      supabase: options.supabase,
    });
    // Metering's plugin loads whatever the organization's metering state:
    // its capability refuses a read itself while metering is off, and the
    // refusal is stored as evidence (docs/investigation-cases.md, C14).
    await requestScope.load(MeteringPlugin, {
      repository: createSupabaseMeteringRepository(options.supabase),
    });
    const metering = requestScope.ctx.get("metering");
    if (!metering) throw new Error("Metering capability did not register");
    await requestScope.load(OperationsPlugin, { repository, metering });
    const operations = requestScope.ctx.get("operations");
    const scope = requestScope.ctx.get("operationsScope");
    if (!operations || !scope) {
      throw new Error("Operations capability did not register");
    }
    const opened = requestScope;
    return {
      ok: true,
      data: { scope, operations, dispose: () => opened.dispose() },
    };
  } catch (error) {
    await requestScope?.dispose();
    // A fixed message, with only the error's name logged: what a plugin or the
    // database threw while loading can carry text that is not the caller's to
    // read, and a route will serialize this failure to the client. If a route
    // ever needs the cause, log more here, never put it in the result.
    console.error("MGM operations composition failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
    return operationsFailure({
      status: 500,
      code: "operations_composition_failed",
      message: "Could not compose operations.",
    });
  }
}
