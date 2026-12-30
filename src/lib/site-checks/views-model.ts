/**
 * The site checks plugin's two views as models (RFC #525; ADR-006): a
 * microgrid's runs (`checks.runs`) and one run, line by line (`checks.run`),
 * so the command line reads what the pages show (`mgm view`). The pages stay
 * page.tsx pages at the same paths, which a browser is served; the host serves
 * these models to GET /api/gui/view.
 *
 * Pure: no server-only import, no clock, no I/O. The loaders (./views.ts)
 * read the rows and hand them here.
 *
 * What a model carries: a run's title, checklist, version, state, dates and
 * its counts per status; a line's ref, section, title, what to check and
 * what to look for, status, reading with its unit, limits, how many photos it
 * has and when it was recorded. It carries no photo, link to one or storage
 * path (ADR-013 decision 7; the run's export gives links to a person), and no
 * person: who started, recorded or submitted is not read.
 *
 * Free text is in several places: a run's title (typed when it is
 * started), and the checklist's own text (its name and each line's section,
 * title, what to check and what to look for, from the imported checklist),
 * as well as a line's comment (written on site). A run's title and a line's
 * comment are carried only in the views' exts (`checks.runs@1`'s
 * `runs[].title`; `checks.run@2`'s `title` and `lines[].comment`, keyed by
 * the run's id and the line's ref), never in a cell, the view's title or an
 * entity's label, which name a run by its checklist and version. So a reader
 * that must not see them can be given the model with those ext paths set to
 * null, which is the only kind of withholding the GUI contract has (ADR-007
 * decision 8, withheld ext paths; src/lib/gui/assistant-reads.ts withholds
 * all three). The checklist's text stays in the cells. If a title or a
 * comment moves into a cell, that stops being possible.
 *
 * A line's revision is in the ext too (`lines[].revision`) and, while the run
 * is open, in the prefill of its Record a line, so a save started from the
 * view names the revision it is based on and is refused if the line has
 * changed since (#531). It is null for an agent client, whose role is not
 * granted it, and withheld from every assistant, which records nothing.
 */
import { z } from "zod";
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import { isSupportedTimezone } from "@/lib/validation/timezone";
import {
  RECORD_RESULT_ACTION,
  RESULT_STATUSES,
  RUN_ENTITY_KIND,
  START_RUN_ACTION,
  STATUS_LABELS,
  SUBMIT_RUN_ACTION,
  runHref,
  type ResultStatus,
  type RunStatus,
} from "./names";

/** The two views' ids. */
export const RUNS_VIEW = "checks.runs" as const;
export const RUN_VIEW = "checks.run" as const;

/** Every cell key the runs view emits: a run's own columns, then one per status. */
export const RUNS_KEYS = ["run", "checklist", "version", "status", "started", "submitted", ...RESULT_STATUSES] as const;

/** Every cell key the run view emits. */
export const RUN_KEYS = ["ref", "section", "line", "requirement", "look_for", "status", "reading", "limits", "photos", "recorded"] as const;

/**
 * At most this many runs, newest first, under the host's row cap
 * (MODEL_CAPS.rows). A microgrid with more shows its newest and says so; the
 * page lists them all.
 */
export const RUNS_LIMIT = 200;

export const RUNS_TITLE = "Site checks";

/** The runs view's ext: each run's title, by its id, in the rows' order. */
export const RUNS_EXT_SCHEMA = "checks.runs@1" as const;
export const RunsExt = z.strictObject({
  runs: z.array(z.strictObject({ run: z.string(), title: z.string().nullable() })),
});
export type RunsExt = z.infer<typeof RunsExt>;

/** The run view's ext: the run's title, and each line's revision and comment by its ref and result, in the lines' order. */
export const RUN_EXT_SCHEMA = "checks.run@2" as const;
export const RunExt = z.strictObject({
  title: z.string().nullable(),
  lines: z.array(
    z.strictObject({
      ref: z.string(),
      result: z.string(),
      revision: z.number().int().min(0).nullable(),
      comment: z.string().nullable(),
    }),
  ),
});
export type RunExt = z.infer<typeof RunExt>;

export type StatusCounts = Record<ResultStatus, number>;

/** A run as both views show it. */
export interface RunShown {
  id: string;
  title: string | null;
  status: RunStatus;
  startedAt: string;
  submittedAt: string | null;
  checklist: string;
  version: string;
  lines: number;
  counts: StatusCounts;
}

/** A line of a run with its result, as the run view shows it. */
export interface LineShown {
  resultId: string;
  /** How many times the line has changed; null when the caller may not read it (an agent client). */
  revision: number | null;
  position: number;
  ref: string;
  section: string;
  title: string;
  what: string;
  lookFor: string;
  /** The line's own unit and limits, from the checklist. */
  unit: string | null;
  min: number | null;
  max: number | null;
  status: ResultStatus;
  readingValue: number | null;
  readingUnit: string | null;
  comment: string | null;
  photos: number;
  recordedAt: string | null;
}

type Row = LoadedModel<"collection">["body"]["rows"][number];

const zoneOf = (tz: string | null) => (tz !== null && isSupportedTimezone(tz) ? tz : "UTC");
const textOr = (fmt: Fmt, s: string | null) => (s === null || s === "" ? fmt.empty() : fmt.text(s));

/**
 * A run's name in a view: its checklist and version. Never its title, which
 * is free text carried only in the ext (see the header).
 */
export const runName = (run: Pick<RunShown, "checklist" | "version">) => `${run.checklist}, version ${run.version}`;

/** "3 meets · 1 fails · 0 clarify · 2 not applicable · 0 monitoring · 4 open". */
export function countsText(counts: StatusCounts): string {
  const order: ResultStatus[] = ["meets", "fails", "clarify", "not_applicable", "monitoring", "open"];
  return order.map((s) => `${counts[s]} ${STATUS_LABELS[s].toLowerCase()}`).join(" · ");
}

/** A line's limits as text: "200–250 V", "at least 0.5 MΩ", "at most 1 Ω", or nothing. */
export function limitsText(fmt: Fmt, line: Pick<LineShown, "unit" | "min" | "max">): string | null {
  if (line.unit === null || (line.min === null && line.max === null)) return null;
  const n = (v: number) => fmt.number(v).text;
  if (line.min !== null && line.max !== null) return `${n(line.min)}–${n(line.max)} ${line.unit}`;
  return line.min !== null ? `at least ${n(line.min)} ${line.unit}` : `at most ${n(line.max!)} ${line.unit}`;
}

export function buildRunsModel({
  microgridId,
  timezone,
  runs,
  total,
  fmt,
}: {
  microgridId: string;
  /** The microgrid's IANA zone, for the dates; an unsupported or missing one reads as UTC. */
  timezone: string | null;
  /** Newest first, at most RUNS_LIMIT. */
  runs: readonly RunShown[];
  /** How many runs the microgrid has, when more than are shown. */
  total: number;
  fmt: Fmt;
}): LoadedModel<"collection"> {
  const tz = zoneOf(timezone);
  // Start a run takes the version to run; the CLI and the page each ask for it.
  const start = { action: START_RUN_ACTION.id, params: { id: microgridId } };
  const rows: Row[] = runs.map((run) => {
    const counts = Object.fromEntries(RESULT_STATUSES.map((s) => [s, fmt.number(run.counts[s])]));
    return {
      id: run.id,
      entity: { kind: RUN_ENTITY_KIND, id: run.id, label: runName(run) },
      href: runHref(microgridId, run.id),
      cells: {
        run: fmt.text(runName(run)),
        checklist: fmt.text(run.checklist),
        version: fmt.text(run.version),
        status: fmt.status("siteCheckRun", run.status),
        started: fmt.datetime(run.startedAt, tz),
        submitted: run.submittedAt === null ? fmt.empty() : fmt.datetime(run.submittedAt, tz),
        ...counts,
      },
      actions: [],
    };
  });
  const ext: RunsExt = { runs: runs.map((run) => ({ run: run.id, title: run.title })) };
  return {
    title: RUNS_TITLE,
    ...(total > runs.length ? { subtitle: `The newest ${runs.length} of ${total} runs.` } : {}),
    actions: [start],
    body: {
      columns: [
        { key: "run", label: "Run", type: "text", priority: 1 },
        { key: "status", label: "Status", type: "status", priority: 1 },
        { key: "meets", label: STATUS_LABELS.meets, type: "number", priority: 1 },
        { key: "fails", label: STATUS_LABELS.fails, type: "number", priority: 1 },
        { key: "clarify", label: STATUS_LABELS.clarify, type: "number", priority: 1 },
        { key: "open", label: STATUS_LABELS.open, type: "number", priority: 1 },
        { key: "not_applicable", label: STATUS_LABELS.not_applicable, type: "number", priority: 2 },
        { key: "monitoring", label: STATUS_LABELS.monitoring, type: "number", priority: 2 },
        { key: "checklist", label: "Checklist", type: "text", priority: 2 },
        { key: "version", label: "Version", type: "text", priority: 3 },
        { key: "started", label: "Started", type: "datetime", priority: 2 },
        { key: "submitted", label: "Submitted", type: "datetime", priority: 3 },
      ],
      rows,
      empty: {
        title: "No runs yet",
        text: "A run works through one checklist at this site, line by line. Import a checklist for the organization first, then start a run of it here.",
        action: start,
      },
    },
    ext: { schema: RUNS_EXT_SCHEMA, data: ext },
  };
}

export function buildRunModel({
  timezone,
  run,
  lines,
  fmt,
}: {
  timezone: string | null;
  run: RunShown;
  /** In the checklist's order. */
  lines: readonly LineShown[];
  fmt: Fmt;
}): LoadedModel<"collection"> {
  const tz = zoneOf(timezone);
  const open = run.status === "in_progress";
  const started = fmt.datetime(run.startedAt, tz).text;
  const submitted = run.submittedAt === null ? null : fmt.datetime(run.submittedAt, tz).text;
  const rows: Row[] = lines.map((line) => {
    const limits = limitsText(fmt, line);
    return {
      id: line.resultId,
      cells: {
        ref: fmt.text(line.ref),
        section: fmt.text(line.section),
        line: fmt.text(line.title),
        requirement: textOr(fmt, line.what),
        look_for: textOr(fmt, line.lookFor),
        status: fmt.status("siteCheckResult", line.status),
        reading: line.readingValue === null ? fmt.empty() : fmt.number(line.readingValue, line.readingUnit ?? undefined),
        limits: textOr(fmt, limits),
        photos: fmt.number(line.photos),
        recorded: line.recordedAt === null ? fmt.empty() : fmt.datetime(line.recordedAt, tz),
      },
      // Recording a line sends its whole result (RecordResultBody); offered while the run is open.
      // It starts with the line's revision alone, never its values: the person gives those.
      actions: open
        ? [
            {
              action: RECORD_RESULT_ACTION.id,
              params: { resultId: line.resultId },
              ...(line.revision === null ? {} : { prefill: { revision: line.revision } }),
            },
          ]
        : [],
    };
  });
  const ext: RunExt = { title: run.title, lines: lines.map((l) => ({ ref: l.ref, result: l.resultId, revision: l.revision, comment: l.comment })) };
  return {
    title: runName(run),
    subtitle: [
      `started ${started}`,
      ...(submitted ? [`submitted ${submitted}`] : []),
      countsText(run.counts),
    ].join(" · "),
    entity: { kind: RUN_ENTITY_KIND, id: run.id, label: runName(run) },
    actions: open ? [{ action: SUBMIT_RUN_ACTION.id, params: { runId: run.id } }] : [],
    body: {
      columns: [
        { key: "ref", label: "Ref", type: "text", priority: 1 },
        { key: "line", label: "Line", type: "text", priority: 1 },
        { key: "status", label: "Status", type: "status", priority: 1 },
        { key: "reading", label: "Reading", type: "number", priority: 1 },
        { key: "limits", label: "Limits", type: "text", priority: 2 },
        { key: "photos", label: "Photos", type: "number", priority: 2 },
        { key: "section", label: "Section", type: "text", priority: 2 },
        { key: "requirement", label: "Check", type: "text", priority: 3 },
        { key: "look_for", label: "Look for", type: "text", priority: 3 },
        { key: "recorded", label: "Recorded", type: "datetime", priority: 3 },
      ],
      rows,
      empty: { title: "This run has no lines" },
    },
    ext: { schema: RUN_EXT_SCHEMA, data: ext },
  };
}
