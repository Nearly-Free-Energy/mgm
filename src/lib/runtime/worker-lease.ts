/**
 * The lease of an application job's run (RFC #398 § 5, ADR-010 decisions 2
 * and 7): a worker route's calls to fn_worker_lease and
 * fn_worker_lease_settle (migration 20261208170000), made with the service
 * client the route already holds (RFC #398 open question 1, option (a)).
 *
 * A route leases first, after the scheduler's secret (./scheduler.ts) and
 * before any other read; it acts only for the leased run's worker, within
 * the job's time bound, through composeWorker (./worker.ts); and it settles
 * last, in a `finally`, so a run it began is recorded whatever happened. A
 * run it never settles (the function was stopped at its hosting limit) is
 * settled as failed with `lease_expired` by the next lease, once the lease
 * has run out.
 *
 * The lease records every write against a run; it does not narrow who may
 * write. The job's own worker functions refuse a call that does not name the
 * worker of a live lease (fn_worker_lease_live), but anyone holding the
 * service-role key can open a lease and then write, so the key itself stays
 * the boundary, as it is for the payments worker. If a job moves to another
 * database identity (open question 1, options (b) or (c)), revisit.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkerIdentity } from "./services";
import { WORKER_JOBS, type ApplicationWorkerJob } from "./worker-jobs";

/** A leased run: who it acts for, and when the route must stop taking work. */
export type WorkerLease = WorkerIdentity & {
  /** The organization of an organization job's worker; null for a duty. */
  organizationId: string | null;
  /** When the lease ends in the database (the time bound plus its margin). */
  leaseExpiresAt: string;
  /**
   * Milliseconds since the epoch at which the job's time bound ends, counted
   * from the lease. composeWorker opens no scope after it, and the route
   * takes no new work after it, so it settles before the lease ends.
   */
  deadline: number;
};

/** What fn_worker_lease answered. Only `leased` lets the route work. */
export type LeaseAnswer =
  | { status: "leased"; lease: WorkerLease }
  /** Another run of the worker holds a live lease; nothing was recorded. */
  | { status: "busy"; workerId: string }
  /** The worker is paused or ended; a skipped run was recorded. */
  | { status: "paused" | "ended"; workerId: string; runId: string };

export type RunOutcome = "succeeded" | "failed" | "skipped";

export class WorkerLeaseError extends Error {
  constructor(
    message: string,
    /** The DETAIL the function raised (worker_not_found, worker_run_not_open, …), or null. */
    readonly code: string | null
  ) {
    super(message);
    this.name = "WorkerLeaseError";
  }
}

/** The application job `job` names in WORKER_JOBS; throws for any other name. */
export function applicationJob(job: string): ApplicationWorkerJob {
  const entry = Object.hasOwn(WORKER_JOBS, job) ? WORKER_JOBS[job] : undefined;
  if (!entry || entry.kind !== "application") {
    throw new WorkerLeaseError(`${job} is not an application job in WORKER_JOBS`, "worker_job_not_leasable");
  }
  return entry;
}

/** A WorkerSeconds value (`"90s"`) in seconds. */
export function timeBoundSeconds(job: ApplicationWorkerJob): number {
  const match = /^([1-9]\d*)s$/.exec(job.timeBound);
  if (!match) throw new Error(`Time bound ${job.timeBound} is not whole seconds`);
  return Number(match[1]);
}

type LeaseRow = { status: string; run_id: string | null; worker_id: string; expires_at: string | null };

/**
 * Leases one run of `job`'s worker: the installation's worker for a duty, or
 * `organizationId`'s for an organization job. Throws WorkerLeaseError when
 * the database refuses (an unknown job, no worker, a read that failed), so
 * the route answers an error and records nothing; answers `busy`, `paused`
 * or `ended` when there is no run to work in.
 */
export async function leaseWorkerRun(
  supabase: SupabaseClient,
  job: string,
  options: { organizationId?: string; now?: () => number } = {}
): Promise<LeaseAnswer> {
  const entry = applicationJob(job);
  const bound = timeBoundSeconds(entry);
  const started = (options.now ?? Date.now)();
  const { data, error } = await supabase.rpc("fn_worker_lease", {
    _job: job,
    _time_bound_seconds: bound,
    ...(options.organizationId === undefined ? {} : { _org_id: options.organizationId }),
  });
  if (error) {
    throw new WorkerLeaseError(`Could not lease a run of ${job}: ${error.message}`, error.details ?? null);
  }
  const row = (Array.isArray(data) ? data[0] : data) as LeaseRow | null | undefined;
  if (!row) throw new WorkerLeaseError(`fn_worker_lease answered nothing for ${job}`, null);
  switch (row.status) {
    case "leased":
      if (!row.run_id || !row.expires_at) break;
      return {
        status: "leased",
        lease: {
          workerId: row.worker_id,
          job,
          runId: row.run_id,
          organizationId: options.organizationId ?? null,
          leaseExpiresAt: row.expires_at,
          deadline: started + bound * 1000,
        },
      };
    case "busy":
      return { status: "busy", workerId: row.worker_id };
    case "paused":
    case "ended":
      if (!row.run_id) break;
      return { status: row.status, workerId: row.worker_id, runId: row.run_id };
  }
  throw new WorkerLeaseError(`fn_worker_lease answered an unknown status for ${job}`, null);
}

/**
 * Ends the leased run with its outcome, its counts (a small object of the
 * job's own tallies) and, for a failed run only, a short error code. Throws
 * WorkerLeaseError when the database refuses, `worker_run_not_open` when
 * the run was already settled, by this route or, after its lease ran out, by
 * the next lease.
 */
export async function settleWorkerRun(
  supabase: SupabaseClient,
  lease: Pick<WorkerLease, "runId">,
  outcome: RunOutcome,
  options: { counts?: Record<string, unknown>; errorCode?: string } = {}
): Promise<void> {
  const { error } = await supabase.rpc("fn_worker_lease_settle", {
    _run_id: lease.runId,
    _outcome: outcome,
    _counts: options.counts ?? null,
    _error_code: options.errorCode ?? null,
  });
  if (error) {
    throw new WorkerLeaseError(`Could not settle run ${lease.runId}: ${error.message}`, error.details ?? null);
  }
}
