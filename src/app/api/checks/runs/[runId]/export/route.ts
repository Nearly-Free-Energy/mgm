import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { reply } from "@/lib/site-checks/answers";
import { INVALID_ID, NOT_FOUND, UNAUTHENTICATED, UNAVAILABLE } from "@/lib/site-checks/refusals";
import { loadRun, SiteChecksReadError, UUID_RE } from "@/lib/site-checks/read";

/**
 * GET /api/checks/runs/[runId]/export — one run as a JSON file: the
 * checklist's name and version, the run's state and counts, and each line
 * with its result, the result's history of changes and its photos, each
 * photo with a signed link that lasts five minutes (RFC #525, slice 2;
 * docs/site-checks.md § 9, "Data export includes runs, results and
 * photos"). Download the photos within that time, or export again.
 *
 * A read: every row is read with the caller's own client under the
 * tables' staff read policies, and the links are signed with it under the
 * bucket's read policy, so the export holds what the caller may read and
 * nothing more. It asks no plugin gate, so a run stays exportable while
 * the plugin is off. It writes nothing.
 *
 * Answer: 200, `application/json`, as an attachment named after the run.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ runId: string }> },
): Promise<NextResponse> {
  const { runId } = await params;
  if (!UUID_RE.test(runId)) return reply(INVALID_ID("run"));

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return reply(UNAUTHENTICATED);

  try {
    const view = await loadRun(supabase, runId);
    if (!view) return reply(NOT_FOUND("Run"));
    const { data: changes, error } = await supabase
      .from("check_result_changes")
      .select("result_id, revision, changed_at, changed_by, old_status, new_status, old_reading_value, new_reading_value, old_comment, new_comment")
      .in(
        "result_id",
        view.lines.map((l) => l.resultId),
      )
      .order("revision");
    if (error) return reply(UNAVAILABLE);
    const byResult = new Map<string, unknown[]>();
    for (const c of changes ?? []) {
      const list = byResult.get(c.result_id) ?? [];
      const { result_id: _resultId, ...change } = c;
      void _resultId;
      list.push(change);
      byResult.set(c.result_id, list);
    }
    const body = {
      format: "mgm.site-checks.run@1",
      exported_at: new Date().toISOString(),
      run: {
        id: view.run.id,
        microgrid_id: view.run.microgridId,
        title: view.run.title,
        status: view.run.status,
        started_at: view.run.startedAt,
        submitted_at: view.run.submittedAt,
        checklist: view.run.checklist,
        version: view.run.version,
        counts: view.run.counts,
      },
      lines: view.lines.map((l) => ({
        ref: l.line.ref,
        section: l.line.section,
        title: l.line.title,
        what: l.line.what,
        look_for: l.line.look_for,
        reading: l.line.reading_unit === null ? null : { unit: l.line.reading_unit, min: l.line.reading_min, max: l.line.reading_max },
        result: {
          status: l.result.status,
          reading_value: l.result.reading_value,
          reading_unit: l.result.reading_unit,
          comment: l.result.comment,
          revision: l.result.revision,
          recorded_at: l.result.recorded_at,
          recorded_by: l.result.recorded_by,
        },
        changes: byResult.get(l.resultId) ?? [],
        photos: l.photos.map((p) => ({ id: p.id, added_at: p.addedAt, taken_at: p.takenAt, url: p.url })),
      })),
    };
    return new NextResponse(JSON.stringify(body, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="site-check-run-${view.run.id}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof SiteChecksReadError) return reply(UNAVAILABLE);
    throw e;
  }
}
