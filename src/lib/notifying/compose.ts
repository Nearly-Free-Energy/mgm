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
 * write route. A reader that must work while Notifying is off composes
 * `composeNotifyingReader` below (the subscriptions page and the
 * notifying.delivery watcher, NTF 3), or, outside Notifying (Monitoring's
 * incident page reads the notice counts, MON 6), calls
 * fn_notifying_source_counts with the person's own client, which asks no
 * plugin. The caller disposes the composition in `finally`.
 *
 * Notifying's plugin loads into an organization's request
 * (requireOrganizationAudience) and, by name, into a worker scope of the
 * notifying-deliver job (NTF 2, #469; RFC § 5.2) and no other job's, so
 * Monitoring's job never gets it (§ 5.1). In that worker scope it provides
 * only `notifyingDelivery` (./delivery.ts), the job's claim and settle bound
 * to the scope's organization and the leased run, and not `notifying` or
 * `notifyingScope`, which rest on a person (userId, roles) a worker scope
 * does not carry.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NOTIFYING_PLUGIN_NAME, NOTIFYING_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { authorizeOrganization, openOrganizationScope } from "@/lib/runtime/scope";
import { requireOrganizationAudience } from "@/lib/runtime/services";
import { NOTIFYING_DELIVER_JOB } from "@/lib/runtime/worker-jobs";
import {
  NotifyingCapability,
  type NotifyingCapabilityContract,
  type NotifyingReaderContract,
} from "./capability";
import {
  notifyingDisabled,
  notifyingFailure,
  notifyingGateUnavailable,
  type NotifyingFailure,
  type NotifyingResult,
} from "./errors";
import { NotifyingDelivery, type NotifyingDeliveryRepository } from "./delivery";
import { createSupabaseNotifyingRepository } from "./infrastructure/supabase-repository";
import type { NotifyingRepository, NotifyingScope } from "./repository";
import "./scope";

export { NOTIFYING_PLUGIN_NAME, NOTIFYING_PLUGIN_VERSION };

export type NotifyingComposition = {
  scope: NotifyingScope;
  notifying: NotifyingCapabilityContract;
  dispose(): Promise<void>;
};

/**
 * What `composeNotifyingReader` returns: the request's scope, the reads that
 * ask no plugin (NotifyingReaderContract) and nothing that writes, and the
 * dispose that ends the composition.
 */
export type NotifyingReaderComposition = {
  scope: NotifyingScope;
  notifying: NotifyingReaderContract;
  dispose(): Promise<void>;
};

/**
 * An organization's request takes the person-facing repository; a worker
 * scope of the notifying-deliver job takes the job's delivery repository,
 * on the route's service client.
 */
export type NotifyingPluginConfig =
  | { repository: NotifyingRepository }
  | { deliveryRepository: NotifyingDeliveryRepository };

/**
 * The Notifying capability plugin. Loaded into a request scope; unloads (and
 * deactivates the capability) when the request's `mgmRequest` goes away. It
 * trusts `organizationId` and `roles` as organization access its composer
 * authorized, so it refuses any other audience first, except a worker scope
 * of the notifying-deliver job, which it opts in to by name.
 */
export const NotifyingPlugin = {
  name: NOTIFYING_PLUGIN_NAME,
  inject: ["mgmRequest"],
  apply(ctx: Context, config: NotifyingPluginConfig) {
    const request = ctx.mgmRequest;
    requireOrganizationAudience(request, "Notifying", { workerJobs: [NOTIFYING_DELIVER_JOB] });
    if (request.audience === "worker") {
      // requireOrganizationAudience let a worker through for this job only.
      if (!request.worker || !("deliveryRepository" in config)) {
        throw new Error("Notifying needs its delivery repository and a leased run in a worker's request");
      }
      let deliveryActive = true;
      ctx.provide(
        "notifyingDelivery",
        new NotifyingDelivery(
          config.deliveryRepository,
          { organizationId: request.organizationId, worker: request.worker },
          () => deliveryActive
        )
      );
      ctx.effect(() => () => {
        deliveryActive = false;
      });
      return;
    }
    if (!("repository" in config)) throw new Error("Notifying needs its repository in an organization's request");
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

/**
 * The read-only composer (NTF 3, #470), built as composeOperationsReader is:
 * a person's subscriptions and an organization's delivery health stay
 * readable while Notifying is off, as the own-rows policy and
 * fn_notifying_health, which ask no plugin, let them (20261208150000 header
 * items 3 and 5). It runs `authorizeOrganization` first, so a tenant-only
 * account, another organization's manager and a missing session are refused
 * exactly as `composeNotifying` refuses them, but it does NOT ask the plugin
 * gate.
 *
 * What it hands out cannot write, by construction: the type has the
 * capability's two reads that ask no plugin and no other member
 * (NotifyingReaderContract), and the object is built from those two methods
 * alone. It loads no scope and no plugin, since it provides no service and
 * reads only through the caller's own client; it reaches no service role.
 *
 * It is kept out of `COMPOSERS` in src/lib/runtime/__tests__/route-surface.test.ts
 * on purpose: that map lists the composers whose call gates a write route,
 * and this one offers no write and asks no gate. A write route must never
 * compose it. If a write is ever added to NotifyingReaderContract, revisit
 * that test's comment and every loader that calls this.
 */
export async function composeNotifyingReader(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<NotifyingResult<NotifyingReaderComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) return accessFailure(access.reason);

  const scope: NotifyingScope = {
    organizationId: options.organizationId,
    userId: access.user.id,
    roles: access.roles,
  };
  let active = true;
  const capability = new NotifyingCapability(
    createSupabaseNotifyingRepository(options.supabase),
    scope,
    () => active
  );
  // The read members, written out, so a method added to the capability is
  // not handed on by accident.
  const notifying: NotifyingReaderContract = {
    listOwnSubscriptions: () => capability.listOwnSubscriptions(),
    health: () => capability.health(),
  };
  return {
    ok: true,
    data: {
      scope,
      notifying,
      dispose: async () => {
        active = false;
      },
    },
  };
}
