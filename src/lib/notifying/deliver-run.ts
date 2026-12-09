/**
 * One run of the notifying-deliver job, between the lease and its settle
 * (NTF 2, #469; RFC #454 § 4.7, § 5.2, § 5.4, § 6). The route
 * (src/app/api/workers/notifying-deliver/route.ts) checks the scheduler's
 * secret, leases the run, calls this, settles the run with what this
 * answers, and requests the heartbeat when this says the run completed and
 * deliveries are not stuck.
 *
 *   1. The retention pass (fn_notifying_prune), across every organization
 *      whatever its Notifying state: the job's `skip` does not apply to it
 *      (WORKER_JOBS' entry). A pass that fails fails the run, and delivery
 *      still goes on.
 *   2. The organizations with deliveries due, where Notifying is on, oldest
 *      first (fn_notifying_due). For each, until the run's cap or its time
 *      bound: one worker scope (composeWorker, which asks Notifying's plugin
 *      for the organization again, the job declaring `skip`), Notifying's
 *      plugin loaded into it for this job, and that organization's part
 *      (./deliver.ts), capped per organization so one cannot hold up the
 *      others (§ 5.4). An organization whose part throws is counted failed,
 *      and the run goes on to the next.
 *   3. Whether deliveries are stuck (§ 5.2, § 6): a delivery still due for
 *      more than ten minutes after the run (fn_notifying_due's `overdue`), an
 *      organization whose pending delivery's last attempt failed, more than
 *      ten minutes after its creation, with nothing sent there in the last
 *      ten (`failing`, which holds through the minutes a retry waits in its
 *      backoff), or a run that handed sends to a channel and sent none.
 *
 * Nothing here takes an id from the request: which organizations and which
 * deliveries come from the database.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { composeWorker } from "@/lib/runtime/worker";
import type { WorkerLease } from "@/lib/runtime/worker-lease";
import type { NoticeChannelRegistry } from "./channels";
import { NotifyingPlugin } from "./compose";
import { addTally, deliverOrganization, emptyTally } from "./deliver";
import { NotifyingDeliveryError, type NotifyingDeliveryRepository } from "./delivery";
import type { NoticeTopicRegistry } from "./topics";

/**
 * A run's bounds (§ 5.4): deliveries per claim, per organization and per
 * run. Together with the job's time bound and the ten-minute stuck rule they
 * bound the mail one organization can cause in a minute.
 */
export type DeliverLimits = Readonly<{ batch: number; perOrganization: number; perRun: number }>;
export const DELIVER_LIMITS: DeliverLimits = Object.freeze({ batch: 10, perOrganization: 50, perRun: 200 });

/** The run's counts, recorded on its mgm_worker_runs row (§ 5.4). */
export type DeliverRunCounts = {
  organizations: number;
  organizations_skipped: number;
  organizations_failed: number;
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
  dropped: number;
  notices_pruned: number;
  deliveries_dropped_off: number;
};

export type DeliverRunResult = {
  outcome: "succeeded" | "failed";
  /** For a failed run: the first refusal's code, in the run row's shape. */
  errorCode: string | null;
  counts: DeliverRunCounts;
  /** Deliveries are stuck: no heartbeat for this run. */
  stuck: boolean;
};

/** The run row's error code shape (mgm_worker_runs_error_code_shape). */
const RUN_ERROR_CODE_RE = /^[A-Za-z0-9_]{1,64}$/;

function codeOf(error: unknown, fallback: string): string {
  const code = error instanceof NotifyingDeliveryError ? error.code : null;
  return code && RUN_ERROR_CODE_RE.test(code) ? code : fallback;
}

export async function runNotifyingDelivery(input: {
  /** The route's service client: the job's database identity. */
  service: SupabaseClient;
  lease: WorkerLease;
  repository: NotifyingDeliveryRepository;
  topics: Pick<NoticeTopicRegistry, "get">;
  channels: Pick<NoticeChannelRegistry, "get">;
  /** MGM's public origin, or null when MGM_APP_URL is not configured. */
  origin: string | null;
  limits?: DeliverLimits;
  now?: () => number;
}): Promise<DeliverRunResult> {
  const { service, lease, repository } = input;
  const limits = input.limits ?? DELIVER_LIMITS;
  const now = input.now ?? Date.now;
  const tally = emptyTally();
  const counts: DeliverRunCounts = {
    organizations: 0,
    organizations_skipped: 0,
    organizations_failed: 0,
    claimed: 0,
    sent: 0,
    retried: 0,
    failed: 0,
    dropped: 0,
    notices_pruned: 0,
    deliveries_dropped_off: 0,
  };
  let errorCode: string | null = null;
  const fail = (code: string) => {
    errorCode ??= code;
  };
  const finish = (stuck: boolean): DeliverRunResult => {
    for (const key of ["claimed", "sent", "retried", "failed", "dropped"] as const) counts[key] = tally[key];
    const sendsAllFailed = tally.attempted > 0 && tally.sent === 0;
    return { outcome: errorCode === null ? "succeeded" : "failed", errorCode, counts, stuck: stuck || sendsAllFailed };
  };

  // 1. The retention pass.
  try {
    const pruned = await repository.prune(lease);
    counts.notices_pruned = pruned.noticesDeleted;
    counts.deliveries_dropped_off = pruned.deliveriesDropped;
  } catch (error) {
    fail(codeOf(error, "prune_failed"));
  }

  // 2. The organizations with deliveries due.
  let due;
  try {
    due = await repository.due(lease);
  } catch (error) {
    fail(codeOf(error, "due_failed"));
    return finish(true);
  }

  for (const organization of due) {
    // Only failing deliveries, waiting in their backoff: nothing to claim.
    if (organization.due === 0) continue;
    if (now() >= lease.deadline || tally.claimed >= limits.perRun) break;
    const part = emptyTally();
    const composed = await composeWorker({ supabase: service, lease, organizationId: organization.organizationId, now });
    if (!composed.ok) {
      // time_bound_passed ends the run's work; plugin_off (turned off since
      // fn_notifying_due read it) and plugin_state_unavailable take no work
      // from that organization in this run.
      if (composed.reason === "time_bound_passed") break;
      counts.organizations_skipped += 1;
      continue;
    }
    try {
      counts.organizations += 1;
      await composed.data.scope.load(NotifyingPlugin, { deliveryRepository: repository });
      const delivery = composed.data.scope.ctx.get("notifyingDelivery");
      if (!delivery) throw new NotifyingDeliveryError("Notifying's delivery capability did not register", null);
      await deliverOrganization({
        delivery,
        topics: input.topics,
        channels: input.channels,
        service,
        origin: input.origin,
        batch: limits.batch,
        cap: Math.min(limits.perOrganization, limits.perRun - tally.claimed),
        deadline: lease.deadline,
        now,
        tally: part,
      });
    } catch (error) {
      counts.organizations_failed += 1;
      fail(codeOf(error, "organization_failed"));
    } finally {
      await composed.data.dispose();
      addTally(tally, part);
    }
  }

  // 3. Stuck: anything still due for more than ten minutes, or failing.
  let overdue: boolean;
  try {
    overdue = (await repository.due(lease)).some((o) => o.overdue || o.failing);
  } catch (error) {
    fail(codeOf(error, "due_failed"));
    overdue = true;
  }
  return finish(overdue);
}
