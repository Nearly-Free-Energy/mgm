import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { gateRoute } from "@/lib/runtime/gate";
import { parseJsonBody } from "@/lib/validation/parse-body";
import { SubmitRunBody } from "@/lib/site-checks/schemas";
import { reply, replyToDatabase } from "@/lib/site-checks/answers";
import { INVALID_ID, NOT_FOUND, UNAUTHENTICATED, UNAVAILABLE } from "@/lib/site-checks/refusals";
import { runContext, SiteChecksReadError, UUID_RE } from "@/lib/site-checks/read";

/**
 * POST /api/checks/runs/[runId]/submit — submit a run, as
 * `checks.submit-run` (RFC #525, slice 1; ADR-013 decision 5).
 *
 * Body: SubmitRunBody, `{}` (a request with no body reads as `{}`). The run
 * is read with the caller's own client (404 for one they cannot see), then
 * the plugin gate answers for its microgrid (409 `site_checks_disabled`,
 * 503). fn_site_checks_submit_run checks access and the plugin again and
 * refuses while any line is open (409 `site_checks_lines_open`, its
 * message counting them).
 *
 * Repeat "safe": a submitted run answers as it is and nothing is written
 * (20261221100000).
 *
 * Answer: 200 `{ status, submitted_at, message }`.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ runId: string }> },
): Promise<NextResponse> {
  const { runId } = await params;
  if (!UUID_RE.test(runId)) return reply(INVALID_ID("run"));
  const parsed = await parseJsonBody(request, SubmitRunBody, { whenEmpty: {} });
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return reply(UNAUTHENTICATED);

  let run: Awaited<ReturnType<typeof runContext>>;
  try {
    run = await runContext(supabase, runId);
  } catch (e) {
    if (e instanceof SiteChecksReadError) return reply(UNAVAILABLE);
    throw e;
  }
  if (!run) return reply(NOT_FOUND("Run"));

  const gate = await gateRoute(supabase, {
    plugin: "site-checks",
    target: { kind: "microgrid", id: run.microgridId },
    method: "POST",
  });
  if (gate) return gate;

  const submitted = await supabase.rpc("fn_site_checks_submit_run", { _run_id: runId });
  if (submitted.error) return replyToDatabase(submitted.error);

  const row = submitted.data as { status: string; submitted_at: string | null };
  return NextResponse.json({ status: row.status, submitted_at: row.submitted_at, message: "Run submitted." });
}
