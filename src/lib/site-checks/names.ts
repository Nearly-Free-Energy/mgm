/**
 * The words and ids the site checks plugin goes by (RFC #525, ADR-013):
 * the six statuses and their labels, the actions' ids and titles, and the
 * pages and routes it builds. Pure and client-safe, so the pages, the routes
 * and the contribution (./surface.ts) spell them one way.
 */
import type { Href } from "@/lib/gui/contract";

/**
 * The six statuses of a result (ADR-013 decision 5), in the order the run
 * page shows them. check_results_status_known (20261221100000) lists the
 * same six; site-checks.test.ts compares them.
 */
export const RESULT_STATUSES = ["open", "meets", "fails", "clarify", "not_applicable", "monitoring"] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];

export const STATUS_LABELS: Readonly<Record<ResultStatus, string>> = {
  open: "Open",
  meets: "Meets",
  fails: "Fails",
  clarify: "Clarify",
  not_applicable: "Not applicable",
  monitoring: "Monitoring",
};

/** A run's states in slice 1 (check_runs_status_known). Signed comes with slice 3. */
export const RUN_STATUSES = ["in_progress", "submitted"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_STATUS_LABELS: Readonly<Record<RunStatus, string>> = {
  in_progress: "In progress",
  submitted: "Submitted",
};

/** The plugin's own entity kinds: a run (named by its pages) and a result (bound by two actions). */
export { SITE_CHECKS_RUN_ENTITY_KIND as RUN_ENTITY_KIND } from "@/lib/plugins/bundled";
export const RESULT_ENTITY_KIND = "checks.result" as const;

/** The actions' ids and titles; SITE_CHECKS_SURFACE (./surface.ts) defines them. */
export const IMPORT_CHECKLIST_ACTION = { id: "checks.import-checklist", title: "Import a checklist" } as const;
export const START_RUN_ACTION = { id: "checks.start-run", title: "Start a run" } as const;
export const RECORD_RESULT_ACTION = { id: "checks.record-result", title: "Record a line" } as const;
export const ADD_PHOTO_ACTION = { id: "checks.add-photo", title: "Add a photo" } as const;
export const SUBMIT_RUN_ACTION = { id: "checks.submit-run", title: "Submit the run" } as const;

export const runsHref = (microgridId: string): Href => `/microgrids/${microgridId}/checks`;
export const runHref = (microgridId: string, runId: string): Href => `/microgrids/${microgridId}/checks/${runId}`;
export const printHref = (microgridId: string, runId: string, blank = false): Href =>
  `/microgrids/${microgridId}/checks/${runId}/print${blank ? "?blank=1" : ""}`;

/** The API routes the pages call; each write is one of the actions above. */
export const importChecklistPath = (organizationId: string) => `/api/checks/organizations/${organizationId}/checklists`;
export const startRunPath = (microgridId: string) => `/api/checks/microgrids/${microgridId}/runs`;
export const recordResultPath = (resultId: string) => `/api/checks/results/${resultId}`;
export const addPhotoPath = (resultId: string) => `/api/checks/results/${resultId}/photos`;
export const submitRunPath = (runId: string) => `/api/checks/runs/${runId}/submit`;
export const exportRunPath = (runId: string) => `/api/checks/runs/${runId}/export`;
