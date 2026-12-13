import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { appUrl } from "@/lib/config/app-url";
import { composeNotifying } from "@/lib/notifying/compose";
import { INVALID_ORGANIZATION, failureAnswer, testSendAnswer } from "@/lib/notifying/responses";
import { SendTestBody } from "@/lib/notifying/schemas";
import { subscriptionsPath } from "@/lib/notifying/test-notice";
import { sendTestNotices } from "@/lib/notifying/test-send";
import { getMgmRuntime } from "@/lib/runtime/root";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The page's absolute address, or null while MGM_APP_URL is unset or invalid; the notice then goes without it. */
function subscriptionsUrl(organizationId: string): string | null {
  try {
    return appUrl(subscriptionsPath(organizationId));
  } catch {
    return null;
  }
}

/**
 * POST /api/organizations/[id]/notifying/test-send — send yourself a test
 * notice through each channel Notifying reaches you on, as
 * `notifying.send-test` (#470; RFC #454 § 4.8, § 7.2).
 *
 * The body is SendTestBody (`@/lib/notifying/schemas`): `{}`.
 *
 *   1. composeNotifying checks the session (getUser), the caller's access to
 *      the organization and Notifying's gate (401, 403, 409
 *      `notifying_disabled`, 503), before anything else runs.
 *   2. fn_notifying_test_send, with the caller's own client, checks the
 *      same again, counts one of the caller's test sends for today (429
 *      `notifying_test_limit` past the limit, 20261209120000) and answers
 *      the caller's own address on each channel; nothing is sent past the
 *      limit.
 *   3. Each channel from the root `noticeChannels` sends it straight, not
 *      through the outbox (sendTestNotices): the email channel sends through
 *      `sendNotice`, which reads and decrypts the organization's sender on
 *      the service client created here, after steps 1 and 2.
 *
 * Every send emails the caller again, so the action declares repeat
 * "unsafe"; the daily limit bounds it.
 *
 * Response: 200 `{ results, sends_today, sends_per_day, message }` when every
 * channel took the notice, 502 `{ results, sends_today, sends_per_day,
 * error, code: "notifying_test_not_sent" }` when one did not, or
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
  const parsed = await parseJsonBody(request, SendTestBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const composed = await composeNotifying({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const claimed = await composed.data.notifying.claimTestSend();
    if (!claimed.ok) {
      const answer = failureAnswer(claimed);
      return NextResponse.json(answer.body, { status: answer.status });
    }
    // The organization's name for the notice's copy, read as the caller
    // (row-level security); a name that cannot be read is left out.
    const { data: organization } = await supabase
      .from("organizations")
      .select("name")
      .eq("id", organizationId)
      .maybeSingle<{ name: string | null }>();
    const runtime = await getMgmRuntime();
    const results = await sendTestNotices({
      claim: claimed.data,
      channels: runtime.noticeChannels,
      service: createServiceClient(),
      orgId: organizationId,
      organizationName: organization?.name ?? null,
      subscriptionsUrl: subscriptionsUrl(organizationId),
    });
    const answer = testSendAnswer(claimed.data, results);
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
