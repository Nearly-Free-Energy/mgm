import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeOperations } from "@/lib/operations/compose";
import { cancelledAnswer, failureAnswer } from "@/lib/operations/responses";
import { CancelInvestigationBody } from "@/lib/operations/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/microgrids/[id]/investigations/[operationId]/cancel — end a
 * running investigation, as `operations.cancel-investigation`
 * (#133 A2-13; docs/investigation-evidence.md § 3, O4).
 *
 * The body is CancelInvestigationBody (`@/lib/operations/schemas`): `{}`.
 * A body of another shape answers 400 `invalid_body`.
 *
 * As the start route composes: the microgrid's organization is read with the
 * caller's own client, composeOperations checks the session, the access and
 * the operations gate, and the capability reads the investigation, which
 * must belong to that microgrid (404 `operations_not_found` otherwise: an
 * investigation is never reachable under another microgrid's path), then
 * cancels it through `fn_operation_transition`, which locks the operation
 * and refuses an ended one (409 `operation_not_running`).
 *
 * A second send changes nothing: the first cancels, the second is refused as
 * above. The action declares repeat "safe" for that reason.
 *
 * Response: 200 `{ investigation_id, status, failure_code, message, href }`,
 * or `{ error, code, field?, reason? }`.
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
  const parsed = await parseJsonBody(request, CancelInvestigationBody);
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
    const cancelled = await composed.data.operations.cancelInvestigation(operationId);
    const answer = cancelled.ok ? cancelledAnswer(cancelled.data) : failureAnswer(cancelled);
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
