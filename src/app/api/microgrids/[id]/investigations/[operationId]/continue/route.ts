import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeOperations } from "@/lib/operations/compose";
import { continuedAnswer, failureAnswer } from "@/lib/operations/responses";
import { ContinueInvestigationBody } from "@/lib/operations/schemas";
import { continueInvestigation } from "@/lib/operations/start";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/microgrids/[id]/investigations/[operationId]/continue — pick a
 * running investigation up where it stopped, as
 * `operations.continue-investigation` (#133 A2-15;
 * docs/investigation-evidence.md § 3, O4).
 *
 * The body is ContinueInvestigationBody (`@/lib/operations/schemas`): `{}`.
 * A body of another shape answers 400 `invalid_body`.
 *
 * Composed as the cancel route is: the microgrid's organization is read with
 * the caller's own client, composeOperations checks the session, the access
 * and the operations gate, and the capability reads the investigation, which
 * must belong to that microgrid (404 `operations_not_found` otherwise: an
 * investigation is never reachable under another microgrid's path).
 * continueInvestigation (`@/lib/operations/start`) then does what a start
 * does after the creation, from what the database holds: it captures when no
 * record is stored, and writes the result from the records that are. An ended
 * investigation is refused (409 `operation_not_running`).
 *
 * A second send never makes a second record when one exists, and the first
 * that completes the investigation leaves the second refused as above, so the
 * action declares repeat "safe".
 *
 * Response: 200 `{ investigation_id, status, failure_code, outcome, message,
 * href }` with `outcome` as the start route's (`completed`, `failed`,
 * `waiting`), or `{ error, code, field?, reason? }`, with `investigation_id`
 * and `href` when the investigation was read as running and a step after that
 * refused: it is then still running.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; operationId: string }> }
): Promise<NextResponse> {
  const { id: microgridId, operationId } = await params;
  if (!UUID_RE.test(microgridId)) {
    return NextResponse.json({ error: "Invalid microgrid id — expected UUID", code: "operations_invalid_microgrid_id" }, { status: 400 });
  }
  if (!UUID_RE.test(operationId)) {
    return NextResponse.json({ error: "Invalid investigation id — expected UUID", code: "operations_invalid_operation_id" }, { status: 400 });
  }
  const parsed = await parseJsonBody(request, ContinueInvestigationBody);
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
    const found = await composed.data.operations.getInvestigation(operationId);
    if (!found.ok) {
      const answer = failureAnswer(found);
      return NextResponse.json(answer.body, { status: answer.status });
    }
    if (found.data.investigation.microgridId !== microgridId.toLowerCase()) {
      return NextResponse.json({ error: "No such investigation.", code: "operations_not_found" }, { status: 404 });
    }
    const continued = await continueInvestigation(composed.data.operations, operationId);
    const answer = continued.ok
      ? continuedAnswer(continued.data)
      : failureAnswer(
          continued.failure,
          continued.investigationId === null
            ? null
            : { investigationId: continued.investigationId, microgridId, continued: true }
        );
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
