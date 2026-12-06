/**
 * POST /api/payments/attempts/[id]/close
 *
 * Manager "Close unpaid checkout" action (payments.close-attempt; #85): asks
 * the provider about one open attempt, records what it verifies as Refresh
 * status does, and closes the attempt unpaid only when the provider still
 * has no outcome, so the bill can get a new checkout. The bill's payment
 * status does not change.
 *
 * Body: {} (CloseAttemptBody in src/lib/payments/schemas.ts); anything
 * else answers 400 { error, field?, code: "invalid_body" } before the
 * attempt is looked up.
 *
 * Answers 200 { attempt, receipts, closed }, `closed` false when the
 * provider settled the attempt instead. 401 without a live session, 404 for
 * an attempt that does not exist, then whatever composePayments and
 * closeUnpaidAttempt answer: 403 for another organization's attempt or an
 * actor who is not a manager, 409 for an attempt that is not open, has no
 * tracking id or holds a payment, 502 or 503 when the provider cannot be
 * asked (nothing is closed then).
 */
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { composePayments } from "@/lib/payments/compose";
import { CloseAttemptBody } from "@/lib/payments/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: attemptId } = await params;
  if (!UUID_RE.test(attemptId)) {
    return NextResponse.json(
      { error: "Invalid attempt id — expected UUID.", reason: "bad_request" },
      { status: 400 }
    );
  }
  const supabase = await createClient();
  // The lookup below runs on the service role, so confirm the session with
  // Supabase Auth first: middleware only verifies the token's signature,
  // which a session signed out elsewhere still passes. composePayments asks
  // Auth again; if the lookup moves after it, this check can go.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    // The same answer composePayments gives a missing session.
    return NextResponse.json(
      { error: "Authentication required.", reason: "payments_unauthenticated" },
      { status: 401 }
    );
  }
  const parsed = await parseJsonBody(request, CloseAttemptBody);
  if (!parsed.ok) return parsed.response;
  // Resolve the owning org with the service client (RLS-independent lookup),
  // then compose with the caller session so org scope is enforced.
  const service = createServiceClient();
  const { data: attempt } = await service
    .from("payment_attempts")
    .select("id, org_id")
    .eq("id", attemptId)
    .maybeSingle<{ id: string; org_id: string }>();
  if (!attempt) {
    return NextResponse.json(
      { error: "Payment attempt not found.", reason: "not_found" },
      { status: 404 }
    );
  }
  const composed = await composePayments({
    supabase,
    organizationId: attempt.org_id,
  });
  if (!composed.ok) {
    return NextResponse.json(
      { error: composed.message, reason: composed.code },
      { status: composed.status }
    );
  }
  try {
    const closed = await composed.data.payments.closeUnpaidAttempt(attemptId);
    if (!closed.ok) {
      return NextResponse.json(
        { error: closed.message, reason: closed.code },
        { status: closed.status }
      );
    }
    return NextResponse.json(closed.data);
  } finally {
    await composed.data.dispose();
  }
}
