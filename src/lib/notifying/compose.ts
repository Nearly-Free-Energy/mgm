/**
 * composeNotifying — the Notifying capability for one authenticated,
 * organization-scoped request on the MGM Cordis runtime (#468; RFC #454 §
 * 3.2; docs/cordis-runtime.md).
 *
 * Built the way composeOperations is: `authorizeOrganization` first (it asks
 * Supabase Auth about the session, so nothing beyond the person's own RLS
 * client runs before a `getUser()`-backed check), then the plugin gate's
 * read, then one scope in which the capability loads. It refuses while the
 * plugin is off, reads included, so it is in COMPOSERS in
 * src/lib/runtime/__tests__/route-surface.test.ts: a call to it gates a
 * write route. A reader that must work while Notifying is off (Monitoring's
 * incident page reads the notice counts, MON 6) calls
 * fn_notifying_source_counts with the person's own client instead, which
 * asks no plugin. The caller disposes the composition in `finally`.
 *
 * Notifying's capability loads only into an organization's request
 * (requireOrganizationAudience); it does not opt in to any worker scope
 * here. NTF 2 (#469) opts it in, by name, to the notifying-deliver job's
 * worker scope only (RFC § 5.2), and Monitoring's job never gets it (§ 5.1).
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NOTIFYING_PLUGIN_NAME, NOTIFYING_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { authorizeOrganization, openOrganizationScope } from "@/lib/runtime/scope";
import { requireOrganizationAudience } from "@/lib/runtime/services";
import { NotifyingCapability, type NotifyingCapabilityContract } from "./capability";
import {
  notifyingDisabled,
  notifyingFailure,
  notifyingGateUnavailable,
  type NotifyingFailure,
  type NotifyingResult,
} from "./errors";
import { createSupabaseNotifyingRepository } from "./infrastructure/supabase-repository";
import type { NotifyingRepository, NotifyingScope } from "./repository";
import "./scope";

export { NOTIFYING_PLUGIN_NAME, NOTIFYING_PLUGIN_VERSION };

export type NotifyingComposition = {
  scope: NotifyingScope;
  notifying: NotifyingCapabilityContract;
  dispose(): Promise<void>;
};

export type NotifyingPluginConfig = {
  repository: NotifyingRepository;
};

/**
 * The Notifying capability plugin. Loaded into a request scope; unloads (and
 * deactivates the capability) when the request's `mgmRequest` goes away. It
 * trusts `organizationId` and `roles` as organization access its composer
 * authorized, so it refuses any other audience first.
 */
export const NotifyingPlugin = {
  name: NOTIFYING_PLUGIN_NAME,
  inject: ["mgmRequest"],
  apply(ctx: Context, config: NotifyingPluginConfig) {
    const request = ctx.mgmRequest;
    requireOrganizationAudience(request, "Notifying");
    if (!request.userId) throw new Error("Notifying requires an authenticated user");
    const scope: NotifyingScope = {
      organizationId: request.organizationId,
      userId: request.userId,
      roles: request.roles,
    };
    let active = true;
    ctx.provide("notifyingScope", scope);
    ctx.provide("notifying", new NotifyingCapability(config.repository, scope, () => active));
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<NotifyingPluginConfig>;

function accessFailure(reason: "invalid_org" | "unauthenticated" | "forbidden"): NotifyingFailure {
  if (reason === "invalid_org") {
    return notifyingFailure({
      status: 400,
      code: "notifying_invalid_org",
      message: "Invalid organization id — expected UUID.",
      field: "org_id",
    });
  }
  if (reason === "unauthenticated") {
    return notifyingFailure({ status: 401, code: "notifying_unauthenticated", message: "Authentication required." });
  }
  return notifyingFailure({
    status: 403,
    code: "notifying_forbidden",
    message: "Not authorized to act on this organization.",
  });
}

export async function composeNotifying(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<NotifyingResult<NotifyingComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) return accessFailure(access.reason);

  // Read through `isPluginEnabledForOrg`, as `MgmGate.check` does, so an
  // unreadable state is the gate's 503, never its 409, before any scope
  // opens. The capability reads it again before each write with the same
  // codes and copy (`requirePlugin` in capability.ts). If the gate's read,
  // codes or copy change, change them here and there too.
  let enabled: boolean;
  try {
    enabled = await isPluginEnabledForOrg(options.supabase, options.organizationId, NOTIFYING_PLUGIN_NAME);
  } catch {
    return notifyingGateUnavailable();
  }
  if (!enabled) return notifyingDisabled();

  let requestScope: Awaited<ReturnType<typeof openOrganizationScope>> | null = null;
  try {
    requestScope = await openOrganizationScope({
      organizationId: options.organizationId,
      userId: access.user.id,
      roles: access.roles,
      supabase: options.supabase,
    });
    await requestScope.load(NotifyingPlugin, {
      repository: createSupabaseNotifyingRepository(options.supabase),
    });
    const notifying = requestScope.ctx.get("notifying");
    const scope = requestScope.ctx.get("notifyingScope");
    if (!notifying || !scope) throw new Error("Notifying capability did not register");
    const opened = requestScope;
    return { ok: true, data: { scope, notifying, dispose: () => opened.dispose() } };
  } catch (error) {
    await requestScope?.dispose();
    // A fixed message, with only the error's name logged: what a plugin or
    // the database threw while loading can carry text that is not the
    // caller's to read.
    console.error("MGM notifying composition failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
    return notifyingFailure({
      status: 500,
      code: "notifying_composition_failed",
      message: "Could not compose Notifying.",
    });
  }
}
