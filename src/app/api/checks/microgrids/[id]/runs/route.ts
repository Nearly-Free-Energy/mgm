import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { gateRoute } from "@/lib/runtime/gate";
import { parseJsonBody } from "@/lib/validation/parse-body";
import { StartRunBody } from "@/lib/site-checks/schemas";
import { reply, replyToDatabase } from "@/lib/site-checks/answers";
import { runHref } from "@/lib/site-checks/names";
import { INVALID_ID, NOT_FOUND, UNAUTHENTICATED, UNAVAILABLE } from "@/lib/site-checks/refusals";
import { microgridOrganization, SiteChecksReadError, UUID_RE } from "@/lib/site-checks/read";

/**
 * POST /api/checks/microgrids/[id]/runs — start a run of a checklist
 * version at the microgrid, as `checks.start-run` (RFC #525, slice 1).
 *
 * Body: StartRunBody, `{ version_id, title? }`. The microgrid is read with
 * the caller's own client (404 for one they cannot see), then the plugin
 * gate answers (409 `site_checks_disabled`, 503).
 * fn_site_checks_start_run checks access and the plugin again, that the
 * version is the organization's (400 `site_checks_version_not_found`),
 * freezes the version and creates one open result per line.
 *
 * Repeat "unsafe": each send starts another run, as a retest is another run.
 *
 * Answer: 201 `{ run_id, href, message }`.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id: microgridId } = await params;
  if (!UUID_RE.test(microgridId)) return reply(INVALID_ID("microgrid"));
  const parsed = await parseJsonBody(request, StartRunBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return reply(UNAUTHENTICATED);

  let microgrid: Awaited<ReturnType<typeof microgridOrganization>>;
  try {
    microgrid = await microgridOrganization(supabase, microgridId);
  } catch (e) {
    if (e instanceof SiteChecksReadError) return reply(UNAVAILABLE);
    throw e;
  }
  if (!microgrid) return reply(NOT_FOUND("Microgrid"));

  const gate = await gateRoute(supabase, {
    plugin: "site-checks",
    target: { kind: "microgrid", id: microgridId },
    method: "POST",
  });
  if (gate) return gate;

  const started = await supabase.rpc("fn_site_checks_start_run", {
    _microgrid_id: microgridId,
    _version_id: parsed.data.version_id,
    _title: parsed.data.title ?? null,
  });
  if (started.error) return replyToDatabase(started.error);

  const runId = started.data as string;
  return NextResponse.json(
    { run_id: runId, href: runHref(microgridId, runId), message: "Run started. Every line is open." },
    { status: 201 },
  );
}
