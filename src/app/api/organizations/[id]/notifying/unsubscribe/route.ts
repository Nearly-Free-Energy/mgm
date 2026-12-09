import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeNotifying } from "@/lib/notifying/compose";
import { INVALID_ORGANIZATION, failureAnswer, unsubscribedAnswer } from "@/lib/notifying/responses";
import { UnsubscribeBody } from "@/lib/notifying/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/organizations/[id]/notifying/unsubscribe — remove your own
 * subscription to one notice topic of the organization on one channel, as
 * `notifying.unsubscribe` (#470; RFC #454 § 4.5, § 7.2).
 *
 * The body is UnsubscribeBody (`@/lib/notifying/schemas`):
 * `{ topic, channel }`. composeNotifying checks the session, the caller's
 * access to the organization and Notifying's gate (401, 403, 409
 * `notifying_disabled`, 503); fn_notifying_unsubscribe, with the caller's
 * own client, removes only the caller's row.
 *
 * A second send finds nothing to remove and answers `removed: false`,
 * writing nothing, so the action declares repeat "safe".
 *
 * Response: 200 `{ removed, message, signals? }`, or `{ error, code, field? }`.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: organizationId } = await params;
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json(INVALID_ORGANIZATION.body, { status: INVALID_ORGANIZATION.status });
  }
  const parsed = await parseJsonBody(request, UnsubscribeBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const composed = await composeNotifying({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const removed = await composed.data.notifying.unsubscribe(parsed.data);
    const answer = removed.ok ? unsubscribedAnswer(removed.data.removed) : failureAnswer(removed);
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
