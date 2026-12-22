import "server-only";

/**
 * The loaders of the site checks plugin's two views (./views-model.ts): a
 * microgrid's runs (`checks.runs`) and one run (`checks.run`).
 *
 * Every read is the caller's own client (`req.supabase`) under the tables'
 * staff read policies (20261221100000, 20261221110000), so a row the caller
 * cannot see reads as missing, as on the pages. Like the pages, they ask no
 * plugin gate: a microgrid's runs stay readable while Site checks is off
 * (ADR-013, docs/plugins/site-checks.md), and the host shows the gate's
 * notice over them with the actions disabled (dispatchView in
 * src/lib/gui/host/server/view.ts).
 *
 * The runs are listed as the page lists them (listRuns in ./read.ts). A
 * run's lines are read here rather than through loadRun, which also reads
 * who recorded each line and makes signed links to the photos: a view needs
 * neither, only how many photos a line has, counted from check_photos
 * without its storage path.
 *
 * For an agent client (mgm_agent) the same reads run under the role's
 * column grants and policies (20261221120000), without a run's title or a
 * line's comment or revision.
 * Its RESTRICTIVE policies read nothing while the assistant or Site checks
 * is off, and the host refuses an agent client before the loader runs then.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { callerOf } from "@/lib/runtime/caller";
import type { RunStatus, ResultStatus } from "./names";
import { emptyCounts, listRuns, readPages, SiteChecksReadError, UUID_RE } from "./read";
import { buildRunModel, buildRunsModel, RUNS_LIMIT, type LineShown, type RunShown } from "./views-model";

type Refusal = Extract<Loaded<never>, { ok: false }>;

export const VIEW_REFUSALS = {
  microgridNotFound: { ok: false, status: 404, message: "This microgrid could not be found." },
  runNotFound: { ok: false, status: 404, message: "This run could not be found." },
  unavailable: { ok: false, status: 503, message: "The site checks could not be read right now. Try again." },
} as const satisfies Record<string, Refusal>;

/** The microgrid's id and IANA zone, or null when the caller cannot see it. */
async function readMicrogrid(supabase: SupabaseClient, id: string): Promise<{ id: string; timezone: string | null } | null> {
  if (!UUID_RE.test(id)) return null;
  // `timezone` is in MICROGRID_PUBLIC_COLUMNS (src/lib/types/microgrid-columns.ts);
  // if it leaves that projection, revisit this select.
  const { data, error } = await supabase
    .from("microgrids")
    .select("id, timezone")
    .eq("id", id)
    .maybeSingle<{ id: string; timezone: string | null }>();
  if (error) throw new SiteChecksReadError("the microgrid");
  return data;
}

export async function loadRunsView(req: SurfaceRequest): Promise<Loaded<LoadedModel<"collection">>> {
  try {
    const microgrid = await readMicrogrid(req.supabase, req.params.id);
    if (!microgrid) return VIEW_REFUSALS.microgridNotFound;
    // An agent client's role is granted no title (20261221120000).
    const runs = await listRuns(req.supabase, microgrid.id, { untitled: callerOf(req.supabase).kind === "agent" });
    const shown: RunShown[] = runs.slice(0, RUNS_LIMIT).map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      startedAt: r.startedAt,
      submittedAt: r.submittedAt,
      checklist: r.checklist,
      version: r.version,
      lines: r.lines,
      counts: r.counts,
    }));
    return {
      ok: true,
      model: buildRunsModel({ microgridId: microgrid.id, timezone: microgrid.timezone, runs: shown, total: runs.length, fmt: req.fmt }),
    };
  } catch (e) {
    if (e instanceof SiteChecksReadError) return VIEW_REFUSALS.unavailable;
    throw e;
  }
}

type RunRow = {
  id: string;
  microgrid_id: string;
  title?: string | null;
  status: RunStatus;
  started_at: string;
  submitted_at: string | null;
  check_list_versions: { version: string; line_count: number; check_lists: { name: string } };
};

type ResultRow = {
  id: string;
  status: ResultStatus;
  reading_value: number | string | null;
  reading_unit: string | null;
  comment?: string | null;
  revision?: number;
  recorded_at: string | null;
  check_lines: {
    position: number;
    ref: string;
    section: string;
    title: string;
    what: string;
    look_for: string;
    reading_unit: string | null;
    reading_min: number | string | null;
    reading_max: number | string | null;
  };
};

const LINE_COLUMNS = "check_lines!inner(position, ref, section, title, what, look_for, reading_unit, reading_min, reading_max)";
const RESULT_COLUMNS = `id, status, reading_value, reading_unit, comment, revision, recorded_at, ${LINE_COLUMNS}`;
// An agent client's token runs as mgm_agent, which is granted no comment,
// no revision and no run title (20261221120000): its entries withhold them from the exts
// anyway (src/lib/gui/assistant-reads.ts), so the loaders do not read them.
const AGENT_RESULT_COLUMNS = `id, status, reading_value, reading_unit, recorded_at, ${LINE_COLUMNS}`;

const num = (v: number | string | null) => (v === null ? null : Number(v));

/** How many photos each of the run's results has, counted from their rows (never their paths). */
async function photoCounts(supabase: SupabaseClient, runId: string): Promise<Map<string, number>> {
  const rows = await readPages<{ id: string; result_id: string }>(
    (from, to) =>
      supabase
        .from("check_photos")
        .select("id, result_id, check_results!inner(run_id)")
        .eq("check_results.run_id", runId)
        .order("id")
        .range(from, to)
        .returns<{ id: string; result_id: string }[]>(),
    "the photos",
  );
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.result_id, (counts.get(r.result_id) ?? 0) + 1);
  return counts;
}

export async function loadRunView(req: SurfaceRequest): Promise<Loaded<LoadedModel<"collection">>> {
  const runId = req.params.runId;
  if (!UUID_RE.test(runId)) return VIEW_REFUSALS.runNotFound;
  const agent = callerOf(req.supabase).kind === "agent";
  try {
    const microgrid = await readMicrogrid(req.supabase, req.params.id);
    if (!microgrid) return VIEW_REFUSALS.microgridNotFound;
    const { data: run, error } = await req.supabase
      .from("check_runs")
      .select(`id, microgrid_id, ${agent ? "" : "title, "}status, started_at, submitted_at, check_list_versions!inner(version, line_count, check_lists!inner(name))`)
      .eq("id", runId)
      .maybeSingle<RunRow>();
    if (error) throw new SiteChecksReadError("the run");
    // A run under another microgrid's path is not this page.
    if (!run || run.microgrid_id !== microgrid.id) return VIEW_REFUSALS.runNotFound;

    const [results, photos] = await Promise.all([
      readPages<ResultRow>(
        (from, to) =>
          req.supabase
            .from("check_results")
            .select(agent ? AGENT_RESULT_COLUMNS : RESULT_COLUMNS)
            .eq("run_id", runId)
            .order("id")
            .range(from, to)
            .returns<ResultRow[]>(),
        "the results",
      ),
      photoCounts(req.supabase, runId),
    ]);
    const counts = emptyCounts();
    const lines: LineShown[] = results
      .map((r) => {
        counts[r.status] += 1;
        return {
          resultId: r.id,
          revision: r.revision ?? null,
          position: r.check_lines.position,
          ref: r.check_lines.ref,
          section: r.check_lines.section,
          title: r.check_lines.title,
          what: r.check_lines.what,
          lookFor: r.check_lines.look_for,
          unit: r.check_lines.reading_unit,
          min: num(r.check_lines.reading_min),
          max: num(r.check_lines.reading_max),
          status: r.status,
          readingValue: num(r.reading_value),
          readingUnit: r.reading_unit,
          comment: r.comment ?? null,
          photos: photos.get(r.id) ?? 0,
          recordedAt: r.recorded_at,
        };
      })
      .sort((a, b) => a.position - b.position);
    const shown: RunShown = {
      id: run.id,
      title: run.title ?? null,
      status: run.status,
      startedAt: run.started_at,
      submittedAt: run.submitted_at,
      checklist: run.check_list_versions.check_lists.name,
      version: run.check_list_versions.version,
      lines: run.check_list_versions.line_count,
      counts,
    };
    return { ok: true, model: buildRunModel({ timezone: microgrid.timezone, run: shown, lines, fmt: req.fmt }) };
  } catch (e) {
    if (e instanceof SiteChecksReadError) return VIEW_REFUSALS.unavailable;
    throw e;
  }
}
