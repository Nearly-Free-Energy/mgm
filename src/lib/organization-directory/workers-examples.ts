import "server-only";

/**
 * Examples of the `org.workers` view (../workers-model.ts), so every GUI can
 * be tested against it: duties that are running, paused, failing, not
 * running and behind, an organization job's worker, and the empty state of
 * an installation with no worker. Built the way the loader builds them, with
 * a fixed clock and a job list of the examples' own, so they do not change
 * as jobs are added to WORKER_JOBS.
 */
import type { ActionRef, ModelOf } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { ActionLink, LoadedModel } from "@/lib/gui/surface";
import {
  buildWorkersModel,
  PAUSE_WORKER_ACTION,
  RESUME_WORKER_ACTION,
  WORKERS_VIEW,
  type WorkerStatusRow,
} from "./workers-model";

const fmt = createFmt({ locale: "en-GB" });
const CHECKED = "2026-12-09T10:00:00.000Z";
const minutesBefore = (m: number) => new Date(Date.parse(CHECKED) - m * 60_000).toISOString();

const JOBS = {
  "operation-retention": { schedule: "*/5 * * * *" },
  "monitoring-evaluate": { schedule: "*/2 * * * *" },
  "notifying-deliver": { schedule: "* * * * *" },
  "example-org-job": { schedule: "0 * * * *" },
};

const worker = (n: number, o: Partial<WorkerStatusRow>): WorkerStatusRow => ({
  worker_id: `e6e6e6e6-0000-4000-8000-00000000000${n}`,
  job: "operation-retention",
  scope_type: "installation",
  org_id: null,
  label: "Worker",
  created_at: "2026-12-01T00:00:00.000Z",
  paused_at: null,
  paused_until: null,
  ended_at: null,
  failures_in_a_row: 0,
  failure_limit: 12,
  last_run_started_at: minutesBefore(3),
  last_run_ended_at: minutesBefore(3),
  last_run_outcome: "succeeded",
  last_run_error_code: null,
  oldest_eligible_seconds: null,
  oldest_eligible_at: null,
  checked_at: CHECKED,
  ...o,
});

/** The models as the loader returns them, before the host fills its fields. */
export const WORKERS_LOADED_EXAMPLES: readonly LoadedModel<"collection">[] = [
  buildWorkersModel({
    fmt,
    jobs: JOBS,
    workers: [
      worker(1, { label: "Investigation retention", oldest_eligible_seconds: 600, oldest_eligible_at: minutesBefore(3) }),
      worker(2, {
        job: "monitoring-evaluate",
        label: "Monitoring",
        failure_limit: 3,
        paused_at: minutesBefore(30),
        paused_until: new Date(Date.parse(CHECKED) + 90 * 60_000).toISOString(),
        last_run_outcome: "skipped",
        last_run_ended_at: minutesBefore(1),
      }),
      worker(3, {
        job: "notifying-deliver",
        label: "Notices",
        failure_limit: 3,
        failures_in_a_row: 4,
        last_run_outcome: "failed",
        last_run_error_code: "statement_timeout",
        last_run_ended_at: minutesBefore(1),
      }),
      worker(4, {
        job: "example-org-job",
        scope_type: "org",
        org_id: "e6e6e6e6-0000-4000-8001-000000000001",
        label: "An organization job",
        failure_limit: 3,
        last_run_ended_at: minutesBefore(200),
      }),
    ],
  }),
  buildWorkersModel({
    fmt,
    jobs: JOBS,
    workers: [
      worker(5, {
        label: "Investigation retention",
        oldest_eligible_seconds: 100_000,
        oldest_eligible_at: minutesBefore(3),
        paused_at: minutesBefore(600),
        paused_until: minutesBefore(60),
      }),
    ],
  }),
  buildWorkersModel({ fmt, jobs: JOBS, workers: [] }),
];

const TITLES: Record<string, string> = { [PAUSE_WORKER_ACTION]: "Pause worker", [RESUME_WORKER_ACTION]: "Resume worker" };

/** An ActionLink as the host resolves it for a super admin. */
const ref = (link: ActionLink): ActionRef => ({
  action: link.action,
  params: { ...link.params },
  label: TITLES[link.action] ?? link.action,
  enabled: true,
  ...(link.prefill === undefined ? {} : { prefill: link.prefill }),
});

/** A loaded model with the fields the host fills, as a GUI receives it. */
function asReceived(loaded: LoadedModel<"collection">): ModelOf<"collection"> {
  return {
    ...loaded,
    type: "view",
    view: WORKERS_VIEW,
    kind: "collection",
    // The installation's view: no organization and no trail.
    org: null,
    trail: [],
    links: [],
    attached: [],
    actions: loaded.actions.map(ref),
    body: {
      ...loaded.body,
      rows: loaded.body.rows.map((row) => ({ ...row, actions: row.actions.map(ref) })),
      empty: { title: loaded.body.empty.title, ...(loaded.body.empty.text ? { text: loaded.body.empty.text } : {}) },
    },
  };
}

export const WORKERS_EXAMPLES: readonly ModelOf<"collection">[] = WORKERS_LOADED_EXAMPLES.map(asReceived);
