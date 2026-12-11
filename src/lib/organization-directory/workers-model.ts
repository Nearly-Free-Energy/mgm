/**
 * The workers view (`org.workers`, #462; RFC #398 § 4.8, § 4.12, open
 * question 5): every worker of the installation, for a super admin, as a
 * `collection` view model, with each worker's pause, its newest recorded
 * run and its flags.
 *
 * Pure: no server-only import, no clock, no I/O. Every age is judged
 * against the database's now() (`checked_at`, read with the rows by
 * fn_worker_status, migration 20261209100000), never the server's clock,
 * so the two clocks are never compared.
 *
 * The flags (§ 4.8, § 4.11), worked out when the view is read:
 *   - failing: failed runs in a row at or over the job's failure limit,
 *     which fn_worker_status reads from fn_worker_job_spec;
 *   - stopped: no recorded run (of any outcome) within three times the
 *     schedule's interval, since the newest run ended or, with none, since
 *     the worker was created. The schedule comes from WORKER_JOBS
 *     (src/lib/runtime/worker-jobs.ts), since the database holds none; a
 *     worker whose job is not there, or has ended, is not judged;
 *   - behind: the oldest eligible row more than a day old at the time of
 *     the check: the age the newest succeeded run reported
 *     (`oldest_eligible_seconds` in its counts; only a job that keeps a
 *     bound by its schedule reports one) plus the time since that run ended
 *     (`checked_at` minus `oldest_eligible_at`), so a backlog that builds
 *     while the worker is paused or skipping still raises it;
 *   - a pause, active or lapsed, shows in the worker's state and its flags'
 *     text.
 *
 * Pause and resume are offered on a duty's row (`installation: "only"`
 * actions, which the host lets an installation view link: actionRef in
 * src/lib/gui/host/shared/merge-actions.ts), prefilled with the job's name. An
 * organization job's worker is listed with no action: its actions come with
 * the first organization job (RFC #398 § 4.1).
 */
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import type { WorkerJob } from "@/lib/runtime/worker-jobs";
import { scheduleIntervalSeconds, STOPPED_AFTER_INTERVALS } from "@/lib/runtime/worker-schedule";

export const WORKERS_VIEW = "org.workers" as const;
export const WORKERS_PATH = "/workers";
export const WORKERS_TITLE = "Workers";
/** A worker of any scope, by its id (`mgm_workers.id`). */
export const WORKER_KIND = "org.worker";
export const PAUSE_WORKER_ACTION = "org.pause-worker" as const;
export const RESUME_WORKER_ACTION = "org.resume-worker" as const;

/** Every cell key the view emits. */
export const WORKERS_KEYS = ["worker", "job", "state", "check", "last_run", "outcome", "failures", "flags"] as const;

/** An age of the oldest eligible row above this flags the worker (RFC #398 § 4.11: "more than a day"). */
export const BEHIND_AFTER_SECONDS = 86_400;
/** The hours a pause is prefilled with; the person may choose 1 to 24. */
export const DEFAULT_PAUSE_HOURS = 1;
/** The time zone of every time on the view: an installation has none of its own. */
const ZONE = "UTC";

/** One row of fn_worker_status, as the database API returns it. */
export interface WorkerStatusRow {
  worker_id: string;
  job: string;
  scope_type: string;
  org_id: string | null;
  label: string;
  created_at: string;
  paused_at: string | null;
  paused_until: string | null;
  ended_at: string | null;
  failures_in_a_row: number;
  failure_limit: number | null;
  last_run_started_at: string | null;
  last_run_ended_at: string | null;
  last_run_outcome: string | null;
  last_run_error_code: string | null;
  oldest_eligible_seconds: number | null;
  oldest_eligible_at: string | null;
  checked_at: string;
}

export type WorkerState = "active" | "paused" | "pause_lapsed" | "ended";
export type WorkerFlag = "failing" | "stopped" | "behind";

type Row = LoadedModel<"collection">["body"]["rows"][number];

/** A span of seconds in words: "45 s", "12 min", "3 h 5 min", "2 d 4 h". */
export function span(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

const at = (iso: string) => new Date(iso).getTime();

/** The worker's pause, as the database counts it: only while its end is ahead. */
export function workerState(row: WorkerStatusRow): WorkerState {
  if (row.ended_at !== null) return "ended";
  if (row.paused_until !== null && at(row.paused_until) > at(row.checked_at)) return "paused";
  if (row.paused_at !== null) return "pause_lapsed";
  return "active";
}

/** What the flags found, each with the figures its text names. */
export interface Flags {
  failing: boolean;
  /** Seconds since the newest recorded run, or since creation; null when not judged. */
  stoppedFor: number | null;
  stopped: boolean;
  /** The schedule's interval in seconds, or null when the job is not in WORKER_JOBS or its schedule cannot be read. */
  interval: number | null;
  /** The oldest eligible row's age in seconds at the check, or null when no succeeded run reported one. */
  eligibleAge: number | null;
  behind: boolean;
}

/**
 * The oldest eligible row's age at the check: the age the newest succeeded
 * run reported, plus the seconds from that run's end to `checked_at`: no
 * succeeded run has reported since, so the row is taken to be still waiting.
 */
export function eligibleAgeAtCheck(row: WorkerStatusRow): number | null {
  if (row.oldest_eligible_seconds === null) return null;
  const since = row.oldest_eligible_at === null ? 0 : Math.max(0, (at(row.checked_at) - at(row.oldest_eligible_at)) / 1000);
  return row.oldest_eligible_seconds + since;
}

export function workerFlags(row: WorkerStatusRow, job: Pick<WorkerJob, "schedule"> | undefined): Flags {
  const failing = row.failure_limit !== null && row.failures_in_a_row >= row.failure_limit;
  const interval = job ? scheduleIntervalSeconds(job.schedule) : null;
  const judged = interval !== null && row.ended_at === null;
  const stoppedFor = judged ? (at(row.checked_at) - at(row.last_run_ended_at ?? row.created_at)) / 1000 : null;
  const stopped = stoppedFor !== null && stoppedFor > STOPPED_AFTER_INTERVALS * interval!;
  const eligibleAge = eligibleAgeAtCheck(row);
  const behind = eligibleAge !== null && eligibleAge > BEHIND_AFTER_SECONDS;
  return { failing, stoppedFor, stopped, interval, eligibleAge, behind };
}

/** The most urgent flag raised, or "ok". */
export function workerCheck(flags: Flags): WorkerFlag | "ok" {
  return flags.failing ? "failing" : flags.stopped ? "stopped" : flags.behind ? "behind" : "ok";
}

/** Every flag raised and the pause, in words, for the row's flags cell. */
function flagText(row: WorkerStatusRow, state: WorkerState, flags: Flags, fmt: Fmt): string {
  const out: string[] = [];
  if (flags.failing) {
    out.push(`${row.failures_in_a_row} failed runs in a row (limit ${row.failure_limit}).`);
  }
  if (flags.stopped) {
    const since = row.last_run_ended_at === null ? "since it was created" : `in ${span(flags.stoppedFor!)}`;
    out.push(`No recorded run ${since}; it runs every ${span(flags.interval!)}.`);
  }
  if (flags.behind) out.push(`Oldest eligible row ${span(flags.eligibleAge!)} old (limit ${span(BEHIND_AFTER_SECONDS)}).`);
  if (state === "paused") out.push(`Paused until ${fmt.datetime(row.paused_until!, ZONE).text} UTC.`);
  if (state === "pause_lapsed") out.push(`Its pause ended at ${fmt.datetime(row.paused_until!, ZONE).text} UTC; its next run, or a pause or resume, records that.`);
  return out.join(" ");
}

export function buildWorkersModel({
  workers,
  jobs,
  fmt,
}: {
  /** As fn_worker_status lists them: duties first, then organization workers. */
  workers: readonly WorkerStatusRow[];
  /** WORKER_JOBS, or a test's list. */
  jobs: Readonly<Record<string, Pick<WorkerJob, "schedule">>>;
  fmt: Fmt;
}): LoadedModel<"collection"> {
  const rows: Row[] = workers.map((w) => {
    const state = workerState(w);
    const flags = workerFlags(w, Object.hasOwn(jobs, w.job) ? jobs[w.job] : undefined);
    const text = flagText(w, state, flags, fmt);
    // A duty's pause and resume; an organization worker's come with organization jobs.
    const actions =
      w.scope_type !== "installation" || state === "ended"
        ? []
        : state === "paused"
          ? [{ action: RESUME_WORKER_ACTION, params: {}, prefill: { job: w.job } }]
          : [{ action: PAUSE_WORKER_ACTION, params: {}, prefill: { job: w.job, hours: DEFAULT_PAUSE_HOURS } }];
    return {
      id: w.worker_id,
      entity: { kind: WORKER_KIND, id: w.worker_id, label: w.label },
      cells: {
        worker: fmt.text(w.label),
        job: fmt.text(w.job),
        state: fmt.status("workerState", state),
        check: fmt.status("workerCheck", workerCheck(flags)),
        last_run: w.last_run_ended_at === null ? fmt.empty() : fmt.datetime(w.last_run_ended_at, ZONE),
        outcome: w.last_run_outcome === null ? fmt.empty() : fmt.status("workerRun", w.last_run_outcome),
        failures: fmt.number(w.failures_in_a_row),
        flags: text === "" ? fmt.empty() : fmt.text(text),
      },
      actions,
    };
  });
  const checked = workers[0]?.checked_at;
  return {
    title: WORKERS_TITLE,
    ...(checked ? { subtitle: `Checked ${fmt.datetime(checked, ZONE).text} UTC` } : {}),
    actions: [],
    body: {
      columns: [
        { key: "worker", label: "Worker", type: "text", priority: 1 },
        { key: "job", label: "Job", type: "text", priority: 2 },
        { key: "state", label: "State", type: "status", priority: 1 },
        { key: "check", label: "Check", type: "status", priority: 1 },
        { key: "last_run", label: "Last run (UTC)", type: "datetime", priority: 1 },
        { key: "outcome", label: "Outcome", type: "status", priority: 2 },
        { key: "failures", label: "Failures in a row", type: "number", priority: 2 },
        { key: "flags", label: "Flags", type: "text", priority: 1 },
      ],
      rows,
      empty: {
        title: "No workers yet",
        text: "A worker runs one job on a schedule, with no one signed in. Each appears here, with its pause, its last run and its flags, once the release that adds its job is installed.",
      },
    },
  };
}
