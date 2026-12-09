import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeNotifying } from "@/lib/notifying/compose";
import { INVALID_ORGANIZATION, failureAnswer, subscribedAnswer } from "@/lib/notifying/responses";
import { SubscribeBody } from "@/lib/notifying/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/organizations/[id]/notifying/subscribe — subscribe yourself to
 * one notice topic of the organization on one channel, as
 * `notifying.subscribe` (#470; RFC #454 § 4.5, § 7.2).
 *
 * The body is SubscribeBody (`@/lib/notifying/schemas`):
 * `{ topic, channel, minimum_severity }`. composeNotifying checks the
 * session, the caller's access to the organization and Notifying's gate
 * (401, 403, 409 `notifying_disabled`, 503); fn_notifying_subscribe, with
 * the caller's own client, subscribes the caller and nobody else, and
 * refuses a topic or channel the database does not list (400
 * `notifying_topic_unknown`, `notifying_channel_unknown`).
 *
 * A second identical send changes nothing (20261209120000 header item 3),
 * so the action declares repeat "safe".
 *
 * Response: 200 `{ topic, channel, minimum_severity, message, signals }`, or
 * `{ error, code, field? }`.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: organizationId } = await params;
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json(INVALID_ORGANIZATION.body, { status: INVALID_ORGANIZATION.status });
  }
  const parsed = await parseJsonBody(request, SubscribeBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const composed = await composeNotifying({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const subscribed = await composed.data.notifying.subscribe(parsed.data);
    const answer = subscribed.ok ? subscribedAnswer(subscribed.data) : failureAnswer(subscribed);
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
