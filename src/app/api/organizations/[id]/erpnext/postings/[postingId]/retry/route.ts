import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeErpnext } from "@/lib/erpnext/compose";
import { INVALID_ORGANIZATION, INVALID_POSTING, failureAnswer, retryAnswer } from "@/lib/erpnext/responses";
import { RetryPostingBody } from "@/lib/erpnext/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/organizations/[id]/erpnext/postings/[postingId]/retry — move a
 * posting that needs attention back to the erpnext-sync job, as
 * `erpnext.retry-posting` (RFC #494 § 6.3; ADR-012 D15, D19).
 *
 * The body is RetryPostingBody (`@/lib/erpnext/schemas`): `{}`.
 *
 *   1. composeErpnext checks the session (getUser), the caller's access to
 *      the organization and ERPNext's gate (401, 403, 409
 *      `erpnext_disabled`, 503), before anything else runs.
 *   2. fn_erpnext_retry_posting (20261215110000), with the caller's own
 *      client, checks the same again, then the posting: one of this
 *      organization (404 `erpnext_retry_not_found`), blocked or failed
 *      (409 `erpnext_retry_not_offered`), of a kind that is on (409
 *      `erpnext_retry_mode_off`), and, for a create of unknown result, sent
 *      to the books the connection names now (409
 *      `erpnext_retry_other_books`). It moves the posting to pending with
 *      its attempts restarted.
 *
 * Nothing here reaches the service role or the books: the job tries the
 * posting again at its next run. A second send finds it pending and changes
 * nothing, so the action declares repeat "safe".
 *
 * Response: 200 `{ status: "pending", retried, waits_for, message, signals:
 * true }`, `waits_for` one of `plugins`, `connection_test`, `mapping`,
 * `customer`, `cutover`, `backoff` (a posting already pending whose next
 * try is later) or null; or `{ error, code, field? }`.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; postingId: string }> }
): Promise<NextResponse> {
  const { id: organizationId, postingId } = await params;
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json(INVALID_ORGANIZATION.body, { status: INVALID_ORGANIZATION.status });
  }
  if (!UUID_RE.test(postingId)) {
    return NextResponse.json(INVALID_POSTING.body, { status: INVALID_POSTING.status });
  }
  const parsed = await parseJsonBody(request, RetryPostingBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const composed = await composeErpnext({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const retried = await composed.data.erpnext.retryPosting(postingId);
    const answer = retried.ok ? retryAnswer(retried.data) : failureAnswer(retried);
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
