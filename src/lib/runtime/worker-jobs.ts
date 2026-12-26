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
 * The first job is Notifying's `notifying-deliver` (#469, migration
 * 20261209130000); Monitoring's `monitoring-evaluate` (MON 5, #472,
 * migration 20261209140000) and the ERPNext plugin's `erpnext-sync` (RFC
 * #494, migration 20261215100000) follow. The retention duty (E5, #461)
 * brings its own. Each re-issues `fn_worker_job_spec` with every job before
 * it.
 *
 * A job that keeps a bound by its schedule (the retention duty) reports the
 * age of the oldest row still eligible on each succeeded run, as a number of
 * seconds under `oldest_eligible_seconds` in the run's counts: the workers
 * view adds the time since that run ended and flags the sum over a day
 * (RFC #398 § 4.11; fn_worker_status, migration 20261209100000, reads that
 * key). If the key or the day changes, change that function and
 * src/lib/organization-directory/workers-model.ts with it.
 */
import type { MgmPluginName } from "@/lib/plugins/bundled";

/** A Postgres duration in whole seconds, as a cron command's `SET LOCAL statement_timeout` takes it. */
export type WorkerSeconds = `${number}s`;

interface WorkerJobBase {
  /** The plugin the job belongs to; its gate decides `whileOff`. */
  plugin: MgmPluginName;
  /** `installation` for a duty (one worker, created by the job's migration), `org` for one worker per organization. */
  scope: "org" | "installation";
  /**
   * The pg_cron schedule of the job's cron entry, in cron syntax. The
   * workers view reads its interval from here (./worker-schedule.ts), since
   * the database holds no schedule, and flags a worker with no recorded run
   * within three of them (#462); worker-jobs.test.ts fails for a schedule
   * whose interval it cannot read.
   */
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

/** Monitoring's scheduled check (RFC #454 § 5.1). */
export const MONITORING_EVALUATE_JOB = "monitoring-evaluate";
/** The name of Notifying's delivery job. */
export const NOTIFYING_DELIVER_JOB = "notifying-deliver";
/** The ERPNext plugin's job, which records customers and invoices in an organization's books (RFC #494 § 4.4). */
export const ERPNEXT_SYNC_JOB = "erpnext-sync";

/**
 * Every job, by name. A name is lower-case words joined by hyphens, as
 * `monitoring-evaluate`.
 */
export const WORKER_JOBS: Readonly<Record<string, Readonly<WorkerJob>>> = Object.freeze({
  /**
   * Reads each site of an organization with Monitoring on, runs its
   * detectors and records incidents, handing their notices to Notifying's
   * outbox in the same transaction (RFC #454 § 5.1, § 5.3). Every two
   * minutes, as decision 3 sets. Five failed runs in a row, ten minutes,
   * flag it: the age at which `monitoring.checking` calls a microgrid
   * unchecked (RFC § 6). `skip` applies per organization, to evaluation
   * only: its retention step, fn_monitoring_retain, deletes resolved
   * incidents across all organizations whatever their Monitoring state,
   * since it only removes (RFC § 4.3, #398 § 4.5;
   * monitoring_evaluate.test.ts shows a disabled organization's old
   * incidents deleted). The time bound leaves the route its 60 seconds of
   * maxDuration with room to settle; the lease outlives it by 60 seconds
   * (fn_worker_lease), and both end before the next tick.
   */
  [MONITORING_EVALUATE_JOB]: Object.freeze({
    plugin: "monitoring",
    scope: "installation",
    kind: "application",
    schedule: "*/2 * * * *",
    failureLimit: 5,
    whileOff: "skip",
    repeat: "safe",
    route: "/api/workers/monitoring-evaluate",
    timeBound: "45s",
  }),
  /**
   * Notifying's delivery (RFC #454 § 5.2; migration 20261209130000): every
   * minute, a duty, through POST /api/workers/notifying-deliver. `skip`
   * applies per organization to delivery only: a run takes no delivery of an
   * organization where Notifying is off (composeWorker asks, and
   * fn_notifying_claim asks again). Its retention pass, fn_notifying_prune,
   * ignores `skip` on purpose and runs across every organization whatever
   * its Notifying state, since it only deletes settled notices after 400
   * days and drops deliveries left waiting where Notifying has been off 7
   * days (decided on #454; notifying_deliver.test.ts shows a disabled
   * organization's old rows are still pruned). The time bound, 45 seconds,
   * ends a run before the next minute's request; its lease outlives it by
   * fn_worker_lease's 60 seconds, and the route's maxDuration, 90 seconds,
   * lies between the bound plus a send in flight and the lease's end. Five
   * failed runs in a row flag it on the workers view.
   *
   * A run's outcome says whether the job ran, not whether mail went out: a
   * send that fails is the delivery's failure, settled `retry` or `failed` on
   * the delivery (src/lib/notifying/deliver.ts), so a run in which every
   * send failed still settles `succeeded`. Only a failed retention pass, a
   * failed read of what is due, an organization whose part threw (a
   * refused worker function among them), or a run that stopped on an error
   * (`run_error`) fails it. A green run is not
   * "notices are going out": that is for the `notifying.delivery` watcher
   * and the heartbeat to say, and the heartbeat is withheld after a run that
   * handed sends to a channel and sent none (`stuck`,
   * src/lib/notifying/deliver-run.ts). If a failed send comes to fail the
   * run, revisit this.
   */
  [NOTIFYING_DELIVER_JOB]: Object.freeze({
    plugin: "notifying",
    scope: "installation",
    kind: "application",
    schedule: "* * * * *",
    failureLimit: 5,
    whileOff: "skip",
    repeat: "safe",
    route: "/api/workers/notifying-deliver",
    timeBound: "45s",
  }),
  /**
   * The ERPNext plugin's job (RFC #494 § 4.4; migration 20261215100000):
   * records each organization's customers and issued invoices in its books,
   * as drafts, every 15 minutes (the decisions of 14 December 2026 on #494,
   * item 4), through POST /api/workers/erpnext-sync. A duty. `skip` applies
   * per organization: a run takes nothing from an organization where
   * ERPNext is off (composeWorker asks, and fn_erpnext_sync_due,
   * fn_erpnext_enqueue, fn_erpnext_claim and fn_erpnext_begin_create ask
   * again). The time bound, 60 seconds, leaves the route's maxDuration (100
   * seconds) room for a posting or a mapping check in flight at it
   * (SYNC_TIMING in src/lib/erpnext/sync.ts) and is below the lease's end
   * (120 seconds; § 14 amendment 8). Four failed runs in a row, an hour,
   * flag it on the workers view. A run's outcome says whether the job ran:
   * a posting the books refuse is that posting's status, and an
   * organization the books stop is its sync state (src/lib/erpnext/
   * sync-run.ts).
   */
  [ERPNEXT_SYNC_JOB]: Object.freeze({
    plugin: "erpnext",
    scope: "installation",
    kind: "application",
    schedule: "*/15 * * * *",
    failureLimit: 4,
    whileOff: "skip",
    repeat: "safe",
    route: "/api/workers/erpnext-sync",
    timeBound: "60s",
  }),
});
