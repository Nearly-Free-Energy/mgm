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
import { OperationsReader } from "./reader";
import {
  operationsFailure,
  type OperationsCapabilityContract,
  type OperationsFailure,
  type OperationsReaderContract,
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

/**
 * What `composeOperationsReader` returns: the request's scope, the read
 * steps and nothing that writes (OperationsReaderContract), and the dispose
 * that ends the composition.
 */
export type OperationsReaderComposition = {
  scope: OperationsScope;
  operations: OperationsReaderContract;
  dispose(): Promise<void>;
};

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

/** What `authorizeOrganization` refused, in the operations capability's words; both composers answer it alike. */
function accessFailure(reason: "invalid_org" | "unauthenticated" | "forbidden"): OperationsFailure {
  if (reason === "invalid_org") {
    return operationsFailure({
      status: 400,
      code: "operations_invalid_org",
      message: "Invalid organization id — expected UUID.",
      field: "org_id",
    });
  }
  if (reason === "unauthenticated") {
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

export async function composeOperations(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<OperationsResult<OperationsComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) return accessFailure(access.reason);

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
  // through this composer; a caller that must read while the plugin is off
  // composes `composeOperationsReader` below, which asks no gate and hands
  // out no write.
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

/**
 * The read-only composer (#133 A2-13; docs/investigation-evidence.md § 10): a
 * stored investigation stays readable while the operations plugin is off, as
 * the tables' `FOR SELECT` policies, which ask no gate, let it. It runs
 * `authorizeOrganization` first, so a tenant-only account, another
 * organization's manager and a missing session are refused exactly as
 * `composeOperations` refuses them, but it does NOT ask the plugin gate: an
 * organization with the plugin off still reads what it stored.
 *
 * What it hands out cannot write, by construction and not by a check: the
 * type has the capability's read members and no other
 * (`OperationsReaderContract`), and the object is built from the reader's read
 * methods alone, so no write step is on it to call, with the plugin on or off.
 * It loads no scope and no plugin, since it provides no service and reads
 * only through the caller's own client, whose policies decide what is seen;
 * it reaches neither metering nor the service role.
 *
 * It is kept out of `COMPOSERS` in src/lib/runtime/__tests__/route-surface.test.ts
 * on purpose: that map lists the composers whose call gates a write route,
 * and this one offers no write and asks no gate. A write route must never
 * compose it. If a write step is ever added to `OperationsReaderContract`, or
 * this composer is handed a method that writes, revisit that test's comment,
 * `composeOperationsReader`'s tests and every loader that calls it.
 */
export async function composeOperationsReader(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<OperationsResult<OperationsReaderComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) return accessFailure(access.reason);

  const scope: OperationsScope = {
    organizationId: options.organizationId,
    userId: access.user.id,
    roles: access.roles,
  };
  let active = true;
  const reader = new OperationsReader(
    createSupabaseOperationsRepository(options.supabase),
    scope,
    () => active
  );
  // The read members, written out, so a method added to the reader class is
  // not handed on by accident.
  const operations: OperationsReaderContract = {
    getInvestigation: (operationId) => reader.getInvestigation(operationId),
    listInvestigations: (microgridId, listOptions) => reader.listInvestigations(microgridId, listOptions),
    getAssistantRunHistory: (operationId) => reader.getAssistantRunHistory(operationId),
  };
  return {
    ok: true,
    data: {
      scope,
      operations,
      dispose: async () => {
        active = false;
      },
    },
  };
}
