import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { gateRoute } from "@/lib/runtime/gate";
import { parseJsonBody } from "@/lib/validation/parse-body";
import { RecordResultBody } from "@/lib/site-checks/schemas";
import { reply, replyToDatabase } from "@/lib/site-checks/answers";
import { INVALID_ID, NOT_FOUND, UNAUTHENTICATED, UNAVAILABLE } from "@/lib/site-checks/refusals";
import { resultContext, SiteChecksReadError, UUID_RE } from "@/lib/site-checks/read";

/**
 * PUT /api/checks/results/[resultId] — record one line of a run, as
 * `checks.record-result` (RFC #525, slice 1; ADR-013 decision 3). The run
 * page sends it each time a line changes.
 *
 * Body: RecordResultBody, the whole result `{ status, reading, comment }`
 * and, from the run page always, `revision`: the line's revision the change
 * is based on. A change to a line someone changed since is refused (409
 * `site_checks_result_changed`), so two devices on one run never overwrite
 * each other unseen.
 * The result is read with the caller's own client (404 for one they cannot
 * see), then the plugin gate answers for its microgrid (409
 * `site_checks_disabled`, 503). fn_site_checks_record checks access and
 * the plugin again, refuses a run that is no longer in progress (409
 * `site_checks_run_closed`) and a reading on a line that takes none, and
 * appends the change to check_result_changes.
 *
 * Repeat "safe": a second identical send finds the result as it is and
 * writes nothing, whatever revision it names, not even a change row (20261221100000), as
 * src/lib/gui/__tests__/repeat/site-checks.ts sends it to show.
 *
 * Answer: 200 `{ status, reading_value, reading_unit, comment, revision, recorded_at }`.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ resultId: string }> },
): Promise<NextResponse> {
  const { resultId } = await params;
  if (!UUID_RE.test(resultId)) return reply(INVALID_ID("result"));
  const parsed = await parseJsonBody(request, RecordResultBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return reply(UNAUTHENTICATED);

  let result: Awaited<ReturnType<typeof resultContext>>;
  try {
    result = await resultContext(supabase, resultId);
  } catch (e) {
    if (e instanceof SiteChecksReadError) return reply(UNAVAILABLE);
    throw e;
  }
  if (!result) return reply(NOT_FOUND("Result"));

  const gate = await gateRoute(supabase, {
    plugin: "site-checks",
    target: { kind: "microgrid", id: result.microgridId },
    method: "PUT",
  });
  if (gate) return gate;

  const recorded = await supabase.rpc("fn_site_checks_record", {
    _result_id: resultId,
    _status: parsed.data.status,
    _reading: parsed.data.reading,
    _comment: parsed.data.comment,
    _expected_revision: parsed.data.revision,
  });
  if (recorded.error) return replyToDatabase(recorded.error);

  const row = recorded.data as {
    status: string;
    reading_value: number | string | null;
    reading_unit: string | null;
    comment: string | null;
    revision: number;
    recorded_at: string | null;
  };
  return NextResponse.json({
    status: row.status,
    reading_value: row.reading_value === null ? null : Number(row.reading_value),
    reading_unit: row.reading_unit,
    comment: row.comment,
    revision: row.revision,
    recorded_at: row.recorded_at,
  });
}
