import "server-only";

/**
 * The site checks plugin's reads (RFC #525), for its pages and routes.
 * Every read is the caller's own client under the tables' staff read
 * policies (20261221100000, 20261221110000), so a row the caller cannot see
 * reads as missing, and reads ask no plugin gate: checklists, runs and
 * photos stay readable while the plugin is off (ADR-013, the plugin's docs
 * page). Photos are read through signed links made with the same client,
 * under the bucket's read policy, and last PHOTO_LINK_SECONDS.
 *
 * The database API answers at most 1000 rows to one request and says
 * nothing when it stops there, so a read that can pass that limit is paged
 * (readPages) or counted in the database (fn_site_checks_run_counts), and a
 * run's photos and changes are found through the run, never through a list
 * of ids in the URL.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CheckLine, CheckPhoto, CheckResult, CheckRun } from "@/lib/types/domain";
import { PHOTO_LINK_SECONDS } from "./files";
import { RESULT_STATUSES, type ResultStatus, type RunStatus } from "./names";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Thrown when a read fails, so a page shows its error boundary rather than an empty list. */
export class SiteChecksReadError extends Error {
  constructor(what: string) {
    super(`site checks: ${what} could not be read`);
  }
}

/** Rows asked for per request. The server may answer fewer (its own limit). */
export const PAGE_ROWS = 1000;

/**
 * Every row a paged read gives. It asks for `PAGE_ROWS` at a time, starts
 * the next page after the rows it actually got, and stops only on an empty
 * page, so a server whose limit is lower than `PAGE_ROWS` still gives every
 * row. `page(from, to)` must order its rows by a unique key, or a row can
 * be read twice or not at all.
 */
export async function readPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  what: string,
): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const from = out.length;
    const { data, error } = await page(from, from + PAGE_ROWS - 1);
    if (error) throw new SiteChecksReadError(what);
    const rows = data ?? [];
    if (rows.length === 0) return out;
    out.push(...rows);
  }
}

export type StatusCounts = Record<ResultStatus, number>;

export function emptyCounts(): StatusCounts {
  return Object.fromEntries(RESULT_STATUSES.map((s) => [s, 0])) as StatusCounts;
}

/** A microgrid's organization, or null when the caller cannot see the microgrid. */
export async function microgridOrganization(
  supabase: SupabaseClient,
  microgridId: string,
): Promise<{ microgridId: string; orgId: string } | null> {
  if (!UUID_RE.test(microgridId)) return null;
  const { data, error } = await supabase
    .from("microgrids")
    .select("id, communities!inner(org_id)")
    .eq("id", microgridId)
    .maybeSingle<{ id: string; communities: { org_id: string } }>();
  if (error) throw new SiteChecksReadError("the microgrid");
  return data ? { microgridId: data.id, orgId: data.communities.org_id } : null;
}

export interface RunSummary {
  id: string;
  title: string | null;
  status: RunStatus;
  startedAt: string;
  submittedAt: string | null;
  checklist: string;
  version: string;
  counts: StatusCounts;
  lines: number;
}

type RunRow = Pick<CheckRun, "id" | "status" | "started_at" | "submitted_at" | "version_id"> & {
  title?: CheckRun["title"];
  check_list_versions: { version: string; line_count: number; check_lists: { name: string } };
};

const RUN_COLUMNS =
  "id, title, status, started_at, submitted_at, version_id, check_list_versions!inner(version, line_count, check_lists!inner(name))";
// Without the title, for a reader granted no title: an agent client's token
// (mgm_agent, 20261221120000), which the runs view reads with (./views.ts).
const RUN_COLUMNS_UNTITLED =
  "id, status, started_at, submitted_at, version_id, check_list_versions!inner(version, line_count, check_lists!inner(name))";

function summaryOf(row: RunRow, counts: StatusCounts): RunSummary {
  return {
    id: row.id,
    title: row.title ?? null,
    status: row.status as RunStatus,
    startedAt: row.started_at,
    submittedAt: row.submitted_at,
    checklist: row.check_list_versions.check_lists.name,
    version: row.check_list_versions.version,
    counts,
    lines: row.check_list_versions.line_count,
  };
}

/**
 * A microgrid's runs, newest first, each with how many of its lines are in
 * each status. With `untitled`, no title is read and each is null.
 */
export async function listRuns(supabase: SupabaseClient, microgridId: string, { untitled = false } = {}): Promise<RunSummary[]> {
  const runs = await readPages<RunRow>(
    (from, to) =>
      supabase
        .from("check_runs")
        .select(untitled ? RUN_COLUMNS_UNTITLED : RUN_COLUMNS)
        .eq("microgrid_id", microgridId)
        .order("started_at", { ascending: false })
        .order("id")
        .range(from, to)
        .returns<RunRow[]>(),
    "the runs",
  );
  if (runs.length === 0) return [];
  // Counted in the database: one row per run, however many results.
  const counted = await readPages<{ run_id: string; counts: Partial<StatusCounts> }>(
    (from, to) => supabase.rpc("fn_site_checks_run_counts", { _microgrid_id: microgridId }).order("run_id").range(from, to),
    "the counts",
  );
  const counts = new Map(counted.map((c) => [c.run_id, { ...emptyCounts(), ...c.counts }]));
  return runs.map((r) => summaryOf(r, counts.get(r.id) ?? emptyCounts()));
}

export interface VersionChoice {
  id: string;
  checklist: string;
  version: string;
  lines: number;
  importedAt: string;
  frozen: boolean;
}

/** The organization's checklist versions, newest first, for Start a run. */
export async function listVersions(supabase: SupabaseClient, orgId: string): Promise<VersionChoice[]> {
  type VersionRow = { id: string; version: string; line_count: number; imported_at: string; frozen_at: string | null; check_lists: { name: string } };
  const rows = await readPages<VersionRow>(
    (from, to) =>
      supabase
        .from("check_list_versions")
        .select("id, version, line_count, imported_at, frozen_at, check_lists!inner(name)")
        .eq("org_id", orgId)
        .order("imported_at", { ascending: false })
        .order("id")
        .range(from, to)
        .returns<VersionRow[]>(),
    "the checklists",
  );
  return rows.map((v) => ({
    id: v.id,
    checklist: v.check_lists.name,
    version: v.version,
    lines: v.line_count,
    importedAt: v.imported_at,
    frozen: v.frozen_at !== null,
  }));
}

export interface PhotoView {
  id: string;
  /** A signed link, or null when one could not be made (the page says so). */
  url: string | null;
  addedAt: string;
  takenAt: string | null;
}

export interface LineView {
  resultId: string;
  line: Pick<CheckLine, "id" | "position" | "ref" | "section" | "title" | "what" | "look_for" | "reading_unit" | "reading_min" | "reading_max">;
  result: Pick<CheckResult, "status" | "reading_value" | "reading_unit" | "comment" | "revision" | "recorded_at" | "recorded_by">;
  photos: PhotoView[];
}

export interface RunView {
  run: RunSummary & { microgridId: string; orgId: string };
  lines: LineView[];
}

/** The run's organization, microgrid and state, or null when the caller cannot see it. */
export async function runContext(
  supabase: SupabaseClient,
  runId: string,
): Promise<{ runId: string; orgId: string; microgridId: string; status: RunStatus } | null> {
  if (!UUID_RE.test(runId)) return null;
  const { data, error } = await supabase
    .from("check_runs")
    .select("id, org_id, microgrid_id, status")
    .eq("id", runId)
    .maybeSingle<{ id: string; org_id: string; microgrid_id: string; status: RunStatus }>();
  if (error) throw new SiteChecksReadError("the run");
  return data ? { runId: data.id, orgId: data.org_id, microgridId: data.microgrid_id, status: data.status } : null;
}

/** A result's run, organization and microgrid, or null when the caller cannot see it. */
export async function resultContext(
  supabase: SupabaseClient,
  resultId: string,
): Promise<{ resultId: string; runId: string; orgId: string; microgridId: string } | null> {
  if (!UUID_RE.test(resultId)) return null;
  const { data, error } = await supabase
    .from("check_results")
    .select("id, run_id, org_id, check_runs!inner(microgrid_id)")
    .eq("id", resultId)
    .maybeSingle<{ id: string; run_id: string; org_id: string; check_runs: { microgrid_id: string } }>();
  if (error) throw new SiteChecksReadError("the result");
  return data ? { resultId: data.id, runId: data.run_id, orgId: data.org_id, microgridId: data.check_runs.microgrid_id } : null;
}

/** How many links one signing request asks for. */
const LINKS_PER_REQUEST = 500;

/** Signed links for stored photos, by path; a path whose link fails maps to null. */
export async function photoLinks(supabase: SupabaseClient, paths: string[]): Promise<Map<string, string | null>> {
  const links = new Map<string, string | null>(paths.map((p) => [p, null]));
  for (let at = 0; at < paths.length; at += LINKS_PER_REQUEST) {
    const batch = paths.slice(at, at + LINKS_PER_REQUEST);
    const { data, error } = await supabase.storage.from("site-check-photos").createSignedUrls(batch, PHOTO_LINK_SECONDS);
    if (error) continue;
    for (const item of data ?? []) if (item.path && !item.error) links.set(item.path, item.signedUrl);
  }
  return links;
}

type PhotoRow = Pick<CheckPhoto, "id" | "result_id" | "storage_path" | "added_at" | "taken_at">;

/** A run's photos, oldest first, found through their results' run and read a page at a time. */
export async function runPhotos(supabase: SupabaseClient, runId: string): Promise<PhotoRow[]> {
  return readPages<PhotoRow>(
    (from, to) =>
      supabase
        .from("check_photos")
        .select("id, result_id, storage_path, added_at, taken_at, check_results!inner(run_id)")
        .eq("check_results.run_id", runId)
        .order("added_at")
        .order("id")
        .range(from, to)
        .returns<(PhotoRow & { check_results: unknown })[]>(),
    "the photos",
  ).then((rows) => rows.map(({ id, result_id, storage_path, added_at, taken_at }) => ({ id, result_id, storage_path, added_at, taken_at })));
}

export type ChangeRow = {
  result_id: string;
  revision: number;
  changed_at: string;
  changed_by: string | null;
  old_status: string;
  new_status: string;
  old_reading_value: number | string | null;
  new_reading_value: number | string | null;
  old_comment: string | null;
  new_comment: string | null;
};

/** Every change to a run's results, by result and revision, found through the run and read a page at a time. */
export async function runChanges(supabase: SupabaseClient, runId: string): Promise<ChangeRow[]> {
  const rows = await readPages<ChangeRow & { check_results: unknown }>(
    (from, to) =>
      supabase
        .from("check_result_changes")
        .select(
          "result_id, revision, changed_at, changed_by, old_status, new_status, old_reading_value, new_reading_value, old_comment, new_comment, check_results!inner(run_id)",
        )
        .eq("check_results.run_id", runId)
        .order("result_id")
        .order("revision")
        .range(from, to)
        .returns<(ChangeRow & { check_results: unknown })[]>(),
    "the changes",
  );
  return rows.map(({ check_results: _run, ...change }) => {
    void _run;
    return change;
  });
}

/**
 * One run, its lines in order, each with its result and its photos.
 * `photos: false` leaves the photos out (the blank print needs none).
 */
export async function loadRun(supabase: SupabaseClient, runId: string, options: { photos: boolean } = { photos: true }): Promise<RunView | null> {
  if (!UUID_RE.test(runId)) return null;
  const { data: run, error } = await supabase
    .from("check_runs")
    .select(`${RUN_COLUMNS}, org_id, microgrid_id`)
    .eq("id", runId)
    .maybeSingle<RunRow & { org_id: string; microgrid_id: string }>();
  if (error) throw new SiteChecksReadError("the run");
  if (!run) return null;

  // At most 500 (a version's line limit), read a page at a time all the same.
  const rows = await readPages<LineView["result"] & { id: string; check_lines: LineView["line"] }>(
    (from, to) =>
      supabase
        .from("check_results")
        .select(
          "id, status, reading_value, reading_unit, comment, revision, recorded_at, recorded_by, check_lines!inner(id, position, ref, section, title, what, look_for, reading_unit, reading_min, reading_max)",
        )
        .eq("run_id", runId)
        .order("id")
        .range(from, to)
        .returns<(LineView["result"] & { id: string; check_lines: LineView["line"] })[]>(),
    "the results",
  );

  const photosByResult = new Map<string, PhotoView[]>();
  if (options.photos && rows.length > 0) {
    const photos = await runPhotos(supabase, runId);
    const links = await photoLinks(
      supabase,
      photos.map((p) => p.storage_path),
    );
    for (const p of photos) {
      const list = photosByResult.get(p.result_id) ?? [];
      list.push({ id: p.id, url: links.get(p.storage_path) ?? null, addedAt: p.added_at, takenAt: p.taken_at });
      photosByResult.set(p.result_id, list);
    }
  }

  const counts = emptyCounts();
  const lines: LineView[] = rows
    .map((r) => {
      counts[r.status as ResultStatus] += 1;
      return {
        resultId: r.id,
        line: r.check_lines,
        result: {
          status: r.status,
          reading_value: r.reading_value === null ? null : Number(r.reading_value),
          reading_unit: r.reading_unit,
          comment: r.comment,
          revision: r.revision,
          recorded_at: r.recorded_at,
          recorded_by: r.recorded_by,
        },
        photos: photosByResult.get(r.id) ?? [],
      };
    })
    .sort((a, b) => a.line.position - b.line.position);
  for (const l of lines) {
    l.line = {
      ...l.line,
      reading_min: l.line.reading_min === null ? null : Number(l.line.reading_min),
      reading_max: l.line.reading_max === null ? null : Number(l.line.reading_max),
    };
  }
  return { run: { ...summaryOf(run, counts), microgridId: run.microgrid_id, orgId: run.org_id }, lines };
}
