import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeOperations } from "@/lib/operations/compose";
import { failureAnswer, startedAnswer } from "@/lib/operations/responses";
import { StartInvestigationBody } from "@/lib/operations/schemas";
import { startInvestigation } from "@/lib/operations/start";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/microgrids/[id]/investigations — investigate one finished local
 * day of the microgrid, as `operations.start-investigation`
 * (#133 A2-13; docs/investigation-evidence.md § 3).
 *
 * The body is StartInvestigationBody (`@/lib/operations/schemas`): `{ date }`.
 * A body of another shape answers 400 `invalid_body`.
 *
 * The microgrid's organization is read with the caller's own client (row
 * level security), then composeOperations checks the session, the caller's
 * access to that organization and the operations gate (409
 * `operations_disabled`, 503 `operations_gate_unavailable`), and
 * startInvestigation (`@/lib/operations/start`) runs the steps through the
 * capability, each of which checks them again: create, capture through
 * metering's `captureSiteDay`, the deterministic investigator, and the
 * result. No service role is used.
 *
 * Not idempotent: the create function takes no request key (evidence E4),
 * so a second send makes a second running investigation, up to the
 * database's bound of 10 on one microgrid (409 `operation_running_limit`).
 * The action declares repeat "unsafe" for that reason.
 *
 * Response: 201 `{ investigation_id, status, failure_code, outcome, message,
 * href }`, where `outcome` is `completed`, `failed` (the investigation ended
 * and says why: metering refused the person, the capture was too large, the
 * zone changed, ...) or `waiting` (the day had only just ended). Any other
 * refusal is `{ error, code, field?, reason? }`, with `investigation_id` and
 * `href` when it came after the investigation was created: the
 * investigation is then still running and can be cancelled.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: microgridId } = await params;
  if (!UUID_RE.test(microgridId)) {
    return NextResponse.json({ error: "Invalid microgrid id — expected UUID", code: "operations_invalid_microgrid_id" }, { status: 400 });
  }
  const parsed = await parseJsonBody(request, StartInvestigationBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized", code: "operations_unauthenticated" }, { status: 401 });
  }
  const { data: microgrid, error } = await supabase
    .from("microgrids")
    .select("id, communities!inner(org_id)")
    .eq("id", microgridId)
    .maybeSingle<{ id: string; communities: { org_id: string } }>();
  if (error) {
    return NextResponse.json(
      { error: "The microgrid could not be read right now. Try again shortly.", code: "operations_unavailable" },
      { status: 503 }
    );
  }
  if (!microgrid) {
    return NextResponse.json({ error: "Microgrid not found.", code: "operations_microgrid_not_found" }, { status: 404 });
  }

  const composed = await composeOperations({ supabase, organizationId: microgrid.communities.org_id });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const started = await startInvestigation(composed.data.operations, {
      microgrid_id: microgridId,
      date: parsed.data.date,
    });
    const answer = started.ok
      ? startedAnswer(started.data)
      : failureAnswer(
          started.failure,
          started.investigationId === null ? null : { investigationId: started.investigationId, microgridId }
        );
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
