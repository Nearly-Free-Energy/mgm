/**
 * composeMonitoring and composeMonitoringReader — the Monitoring capability
 * for one authenticated, organization-scoped request on the MGM Cordis
 * runtime (#471; RFC #454 § 3.1; docs/cordis-runtime.md).
 *
 * composeMonitoring is built the way composeOperations and composeNotifying
 * are: `authorizeOrganization` first (it asks Supabase Auth about the
 * session, so nothing beyond the person's own RLS client runs before a
 * `getUser()`-backed check), then the plugin gate's read, then one scope in
 * which the capability loads. It refuses while the plugin is off, reads
 * included, so it is in COMPOSERS in
 * src/lib/runtime/__tests__/route-surface.test.ts: a call to it gates a
 * write route. composeMonitoringReader asks no gate and hands out only the
 * read of stored incidents, as composeOperationsReader does, so it stays out
 * of COMPOSERS. The caller disposes the composition in `finally`.
 *
 * Monitoring's plugin loads into an organization's request, and, by name,
 * into the monitoring-evaluate job's worker scope only (RFC § 5.1,
 * requireOrganizationAudience): there it provides `monitoringWorker`
 * (./worker.ts), the job's two per-microgrid steps, and not the
 * capability, which needs a person.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MONITORING_PLUGIN_NAME, MONITORING_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { authorizeOrganization, openOrganizationScope } from "@/lib/runtime/scope";
import { requireOrganizationAudience } from "@/lib/runtime/services";
import { MonitoringCapability, type DetectorLookup } from "./capability";
import {
  monitoringDisabled,
  monitoringFailure,
  monitoringGateUnavailable,
  type MonitoringFailure,
  type MonitoringResult,
} from "./errors";
import { createSupabaseMonitoringRepository } from "./infrastructure/supabase-repository";
import { MonitoringReader } from "./reader";
import { MONITORING_EVALUATE_JOB } from "@/lib/runtime/worker-jobs";
import type { MonitoringWorkerRepository } from "./infrastructure/worker-repository";
import { MonitoringWorker } from "./worker";
import type {
  MonitoringCapabilityContract,
  MonitoringReaderContract,
  MonitoringRepository,
  MonitoringScope,
} from "./repository";
import "./scope";

export { MONITORING_PLUGIN_NAME, MONITORING_PLUGIN_VERSION };

export type MonitoringComposition = {
  scope: MonitoringScope;
  monitoring: MonitoringCapabilityContract;
  dispose(): Promise<void>;
};

/**
 * What `composeMonitoringReader` returns: the request's scope, the reads of
 * stored incidents, checking times and rules and nothing else
 * (MonitoringReaderContract), and the dispose that ends the composition.
 */
export type MonitoringReaderComposition = {
  scope: MonitoringScope;
  monitoring: MonitoringReaderContract;
  dispose(): Promise<void>;
};

export type MonitoringPluginConfig = {
  /** The person's repository, on their own client; required in an organization's request. */
  repository?: MonitoringRepository;
  /**
   * The detectors a rule may name: the root's `monitoringDetectors`, which
   * platform plugins register into (RFC § 4.2; ./platform-plugin.ts).
   */
  detectors: DetectorLookup;
  /**
   * In the monitoring-evaluate job's worker scope only: the job's
   * repository, on the route's client with the leased worker and run, and
   * the microgrids the run took for the scope's organization.
   */
  worker?: { repository: Pick<MonitoringWorkerRepository, "apply" | "markAttempt">; microgridIds: readonly string[] };
};

/**
 * The Monitoring capability plugin. Loaded into a request scope; unloads
 * (and deactivates the capability) when the request's `mgmRequest` goes
 * away. It trusts `organizationId` and `roles` as organization access its
 * composer authorized, so it refuses any other audience first.
 */
export const MonitoringPlugin = {
  name: MONITORING_PLUGIN_NAME,
  inject: ["mgmRequest"],
  apply(ctx: Context, config: MonitoringPluginConfig) {
    const request = ctx.mgmRequest;
    requireOrganizationAudience(request, "Monitoring", { workerJobs: [MONITORING_EVALUATE_JOB] });
    if (request.audience === "worker") {
      if (!config.worker) throw new Error("Monitoring in a worker scope needs the job's repository");
      let running = true;
      ctx.provide("monitoringWorker", new MonitoringWorker(config.worker.repository, config.worker.microgridIds, () => running));
      ctx.effect(() => () => {
        running = false;
      });
      return;
    }
    if (!request.userId) throw new Error("Monitoring requires an authenticated user");
    if (!config.repository) throw new Error("Monitoring in an organization's request needs its repository");
    const scope: MonitoringScope = {
      organizationId: request.organizationId,
      userId: request.userId,
      roles: request.roles,
    };
    let active = true;
    ctx.provide("monitoringScope", scope);
    const repository = config.repository;
    ctx.provide("monitoring", new MonitoringCapability(repository, scope, config.detectors, () => active));
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<MonitoringPluginConfig>;

/** What `authorizeOrganization` refused, in the capability's words; both composers answer it alike. */
function accessFailure(reason: "invalid_org" | "unauthenticated" | "forbidden"): MonitoringFailure {
  if (reason === "invalid_org") {
    return monitoringFailure({
      status: 400,
      code: "monitoring_invalid_org",
      message: "Invalid organization id — expected UUID.",
      field: "org_id",
    });
  }
  if (reason === "unauthenticated") {
    return monitoringFailure({ status: 401, code: "monitoring_unauthenticated", message: "Authentication required." });
  }
  return monitoringFailure({
    status: 403,
    code: "monitoring_forbidden",
    message: "Not authorized to act on this organization.",
  });
}

export async function composeMonitoring(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<MonitoringResult<MonitoringComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) return accessFailure(access.reason);

  // Read through `isPluginEnabledForOrg`, as `MgmGate.check` does, so an
  // unreadable state is the gate's 503, never its 409, before any scope
  // opens. The capability reads it again before its write with the same
  // codes and copy (`requirePlugin` in capability.ts). If the gate's read,
  // codes or copy change, change them here and there too. The refusal covers
  // reads as well as writes, as composeOperations' does; a caller that must
  // read stored incidents while the plugin is off composes
  // `composeMonitoringReader` below.
  let enabled: boolean;
  try {
    enabled = await isPluginEnabledForOrg(options.supabase, options.organizationId, MONITORING_PLUGIN_NAME);
  } catch {
    return monitoringGateUnavailable();
  }
  if (!enabled) return monitoringDisabled();

  let requestScope: Awaited<ReturnType<typeof openOrganizationScope>> | null = null;
  try {
    requestScope = await openOrganizationScope({
      organizationId: options.organizationId,
      userId: access.user.id,
      roles: access.roles,
      supabase: options.supabase,
    });
    const detectors = requestScope.ctx.get("monitoringDetectors");
    if (!detectors) throw new Error("The monitoringDetectors registry is not on the runtime root");
    await requestScope.load(MonitoringPlugin, {
      repository: createSupabaseMonitoringRepository(options.supabase),
      detectors,
    });
    const monitoring = requestScope.ctx.get("monitoring");
    const scope = requestScope.ctx.get("monitoringScope");
    if (!monitoring || !scope) throw new Error("Monitoring capability did not register");
    const opened = requestScope;
    return { ok: true, data: { scope, monitoring, dispose: () => opened.dispose() } };
  } catch (error) {
    await requestScope?.dispose();
    // A fixed message, with only the error's name logged: what a plugin or
    // the database threw while loading can carry text that is not the
    // caller's to read.
    console.error("MGM monitoring composition failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
    return monitoringFailure({
      status: 500,
      code: "monitoring_composition_failed",
      message: "Could not compose Monitoring.",
    });
  }
}

/**
 * The read-only composer (RFC #454 § 3.1, § 4.9): stored incidents stay
 * readable while Monitoring is off, as the incidents table's `FOR SELECT`
 * policy, which asks no gate, lets them, and so does when each microgrid was
 * last checked (fn_monitoring_health, times only, which asks no plugin
 * either), so an open incident is shown with that time (§ 4.9), and the
 * organization's stored rules (their policy asks no plugin), which the
 * monitoring.checking watcher reads. It runs `authorizeOrganization`
 * first, so a tenant-only account, another organization's manager and a
 * missing session are refused exactly as `composeMonitoring` refuses them,
 * but it does NOT ask the plugin gate.
 *
 * What it hands out cannot write, by construction and not by a check: the
 * type has the reader's six read members and no other
 * (`MonitoringReaderContract`), and the object is built from those methods
 * alone. It loads no scope and no plugin, since it provides no service and
 * reads only through the caller's own client, whose policy decides what is
 * seen; it reaches neither metering, Notifying nor the service role.
 *
 * It is kept out of `COMPOSERS` in src/lib/runtime/__tests__/route-surface.test.ts
 * on purpose: that map lists the composers whose call gates a write route,
 * and this one offers no write and asks no gate. A write route must never
 * compose it. If a write step is ever added to `MonitoringReaderContract`,
 * or this composer is handed a method that writes, revisit that test's
 * comment, this composer's tests and every loader that calls it.
 */
export async function composeMonitoringReader(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<MonitoringResult<MonitoringReaderComposition>> {
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) return accessFailure(access.reason);

  const scope: MonitoringScope = {
    organizationId: options.organizationId,
    userId: access.user.id,
    roles: access.roles,
  };
  let active = true;
  const reader = new MonitoringReader(createSupabaseMonitoringRepository(options.supabase), scope, () => active);
  // The read members, written out, so a method added to the reader class is
  // not handed on by accident.
  const monitoring: MonitoringReaderContract = {
    listIncidents: (microgridId, listOptions) => reader.listIncidents(microgridId, listOptions),
    getIncident: (incidentId) => reader.getIncident(incidentId),
    listMeterIncidents: (summary) => reader.listMeterIncidents(summary),
    listOpenIncidents: (listOptions) => reader.listOpenIncidents(listOptions),
    health: () => reader.health(),
    listOrganizationRules: () => reader.listOrganizationRules(),
  };
  return {
    ok: true,
    data: {
      scope,
      monitoring,
      dispose: async () => {
        active = false;
      },
    },
  };
}
