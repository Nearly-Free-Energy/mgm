/**
 * The jobs a worker may run (RFC #398 § 4.6): the code-owned list of
 * unattended work. A worker (`mgm_workers`, migration 20261208120000) runs
 * exactly one job from this list, and nothing else.
 *
 * Mirrored in SQL by `fn_worker_job_spec(_job)`, which answers each job's
 * plugin, scope, kind, failure limit and while-off behaviour and whose NULL
 * answer the CHECKs on `mgm_workers.job` refuse. A job's entry comes with
 * its migration: the commit that adds an entry here re-issues
 * `fn_worker_job_spec` with a WHEN for it (in the shape that function's
 * comment gives) and, for a database job, creates its function and cron
 * entry. `worker-jobs.test.ts` reads the newest migration's
 * `fn_worker_job_spec` and fails while any field differs from this list.
 *
 * No job exists yet. The first come with the retention duty (E5, #461) and
 * #454's `monitoring-evaluate` and `notifying-deliver`.
 */
import type { MgmPluginName } from "@/lib/plugins/bundled";

/** A Postgres duration in whole seconds, as a cron command's `SET LOCAL statement_timeout` takes it. */
export type WorkerSeconds = `${number}s`;

interface WorkerJobBase {
  /** The plugin the job belongs to; its gate decides `whileOff`. */
  plugin: MgmPluginName;
  /** `installation` for a duty (one worker, created by the job's migration), `org` for one worker per organization. */
  scope: "org" | "installation";
  /** The pg_cron schedule of the job's cron entry, in cron syntax. */
  schedule: string;
  /** Failed runs in a row at which the workers view flags the worker (§ 4.8). A positive integer. */
  failureLimit: number;
  /**
   * While the job's plugin is off for an organization: `skip` records a
   * skipped run and does nothing; `run` runs anyway, allowed only for a job
   * that only ends or removes (§ 4.5).
   */
  whileOff: "run" | "skip";
  /** Every job is safe to repeat: a repeated run writes no record twice (§ 4.6). */
  repeat: "safe";
}

/** Work that only reads and writes the database, started by pg_cron through the dispatcher (§ 4.8). */
export interface DatabaseWorkerJob extends WorkerJobBase {
  kind: "database";
  /** The job's function in `public`, granted to `mgm_worker` alone. */
  function: string;
  /** The run's bound, set in the cron command before its statement starts (#398 phase 0, result 5). */
  statementTimeout: WorkerSeconds;
}

/** Work that needs MGM's own code, called by the scheduler on its route (§ 5). */
export interface ApplicationWorkerJob extends WorkerJobBase {
  kind: "application";
  /** The job's route, listed in WORKER_ROUTES (E8, #464). */
  route: string;
  /** The run's time bound; its lease outlives it (§ 5). */
  timeBound: WorkerSeconds;
}

export type WorkerJob = DatabaseWorkerJob | ApplicationWorkerJob;

/**
 * Every job, by name. A name is lower-case words joined by hyphens, as
 * `monitoring-evaluate`. Empty until the first job's migration.
 */
export const WORKER_JOBS: Readonly<Record<string, Readonly<WorkerJob>>> = Object.freeze({});
