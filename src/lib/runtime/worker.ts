/**
 * composeWorker — a request scope for one run of an application job, for one
 * worker and one organization (RFC #398 § 4.5 and § 5, ADR-010 decision 7).
 *
 * A worker route checks the scheduler's secret (./scheduler.ts), leases a
 * run (./worker-lease.ts), and then, for each organization it takes work
 * from, opens one scope here, loads the plugins its job opted into, works,
 * and disposes the scope in `finally`. A scope carries one `organizationId`, so an
 * installation job (a duty) opens one per organization; an organization
 * job's worker opens one for its own organization only.
 *
 * The scope's request has `audience: "worker"`, the leased worker and run in
 * `worker`, no user, no roles and the route's service client. Every
 * capability plugin refuses to load into it unless it opts in for the job by
 * name (requireOrganizationAudience in ./services.ts), and the tenant app
 * loads only into a tenant's scope. No existing composer accepts a worker:
 * authorizeOrganization and authorizeTenant need a person, and that stays so.
 *
 * The plugin check (§ 4.5): for a job that declares `whileOff: "skip"`,
 * composeWorker asks mgm_plugin_enabled_for_org for the organization and the
 * job's plugin before it opens the scope, and answers `plugin_off` while it
 * is off, so a run takes no work from that organization. A job that declares
 * `run` is not asked: WORKER_JOBS allows `run` only for a job that only ends
 * or removes. That is why composeWorker is not in route-surface.test.ts's
 * COMPOSERS: a call to it does not always ask the gate, so it cannot count
 * as gating a route, and each worker route is an UNGATED_WRITES entry with
 * its reason (CLAUDE.md, "Cordis runtime").
 *
 * It provides no service of its own, so REQUEST_SERVICES is unchanged; a
 * plugin that opts in provides into the scope as it would into any other,
 * and any new service name it provides joins REQUEST_SERVICES.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { openOrganizationScope, UUID_RE, type OrganizationScope } from "./scope";
import { applicationJob, type WorkerLease } from "./worker-lease";

export type WorkerScopeRefusal =
  /** The organization id is not a UUID. */
  | "invalid_org"
  /** The lease names no application job in WORKER_JOBS. */
  | "not_application_job"
  /** The lease is an organization job's, for another organization. */
  | "other_organization"
  /** The job's time bound has passed: take no more work in this run. */
  | "time_bound_passed"
  /** The job's plugin is off for the organization and the job declares `skip`. */
  | "plugin_off"
  /** The plugin's state could not be read; take no work from it in this run. */
  | "plugin_state_unavailable";

/**
 * The caller disposes the scope in `finally`, as every composer's caller
 * does (scope-dispose.test.ts): `const composed = await composeWorker(…)`,
 * then `try { … } finally { await composed.data.dispose(); }`.
 */
export type WorkerComposition =
  | { ok: true; data: { scope: OrganizationScope; dispose(): Promise<void> } }
  | { ok: false; reason: WorkerScopeRefusal };

export async function composeWorker(options: {
  /** The route's service client: the job's database identity (RFC #398 open question 1, option (a)). */
  supabase: SupabaseClient;
  /** The run leased by leaseWorkerRun. */
  lease: WorkerLease;
  /** The organization the run takes work from now. */
  organizationId: string;
  /** Extra request-level service names to isolate (tests, new plugins). */
  isolate?: readonly string[];
  now?: () => number;
}): Promise<WorkerComposition> {
  const { supabase, lease, organizationId } = options;
  if (!UUID_RE.test(organizationId)) return { ok: false, reason: "invalid_org" };
  let job;
  try {
    job = applicationJob(lease.job);
  } catch {
    return { ok: false, reason: "not_application_job" };
  }
  if (lease.organizationId !== null && lease.organizationId.toLowerCase() !== organizationId.toLowerCase()) {
    return { ok: false, reason: "other_organization" };
  }
  if ((options.now ?? Date.now)() >= lease.deadline) return { ok: false, reason: "time_bound_passed" };

  if (job.whileOff === "skip") {
    let enabled: boolean;
    try {
      enabled = await isPluginEnabledForOrg(supabase, organizationId, job.plugin);
    } catch {
      return { ok: false, reason: "plugin_state_unavailable" };
    }
    if (!enabled) return { ok: false, reason: "plugin_off" };
  }

  const scope = await openOrganizationScope(
    { organizationId, userId: null, roles: [], supabase },
    {
      audience: "worker",
      worker: { workerId: lease.workerId, job: lease.job, runId: lease.runId },
      isolate: options.isolate,
    }
  );
  return { ok: true, data: { scope, dispose: () => scope.dispose() } };
}
