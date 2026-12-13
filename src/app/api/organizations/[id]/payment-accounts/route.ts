/**
 * GET /api/organizations/[id]/payment-accounts — list org merchant accounts
 * (redacted: readiness + test results, never saved secrets).
 *
 * POST — test and save a Pesapal merchant account: the organization
 * default, the account `accountId` names, or a new one (`createOverride`).
 * The action payments.save-merchant-account. The body is
 * SaveMerchantAccountBody (src/lib/payments/schemas.ts), refused with the
 * route's own answers (SAVE_MERCHANT_ACCOUNT_REFUSALS). The work is the
 * Payments capability's saveMerchantAccount, which runs while Payments is
 * off, since merchant setup comes before enabling it
 * (docs/payments-rollout.md; the route's PaymentExemption in
 * src/lib/runtime/__tests__/route-rules.ts):
 * - consumerSecret blank + existing account → keep the saved secret.
 * - First configuration requires a secret.
 * - A send that changes nothing the account holds asks Pesapal nothing and
 *   saves nothing: 200 with `changed: false`, unless it sends `retest`,
 *   which tests and registers an existing account again.
 * Answers 200 { status: "success", message, accountId, changed }, else
 * { error, reason?, field? } with the capability's status: 400, 403, 404 (no such
 * account in the organization), 409 (the account changed meanwhile), 500,
 * 503 (Pesapal refused the credentials or the notification URL, with the
 * active configuration kept).
 */
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { currentUserCanAccessOrg } from "@/lib/auth/access";
import { composePayments } from "@/lib/payments/compose";
import { SAVE_MERCHANT_ACCOUNT_REFUSALS, SaveMerchantAccountBody } from "@/lib/payments/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function redact<T extends Record<string, unknown>>(row: T): T {
  const copy = { ...row };
  delete (copy as Record<string, unknown>).secret_encrypted;
  return copy;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: orgId } = await params;
  if (!UUID_RE.test(orgId)) {
    return NextResponse.json({ error: "Invalid organization id." }, { status: 400 });
  }
  const supabase = await createClient();
  if (!(await currentUserCanAccessOrg(supabase, orgId))) {
    return NextResponse.json({ error: "Not authorized." }, { status: 403 });
  }
  const { data, error } = await supabase
    .from("payment_merchant_accounts")
    .select(
      "id, org_id, provider, display_name, sandbox, consumer_key, base_url, ipn_id, ipn_url, version, is_default, disabled, last_tested_at, last_test_status, last_test_message, created_at, updated_at"
    )
    .eq("org_id", orgId)
    .order("created_at", { ascending: true });
  if (error) {
    if (error.code === "42P01") {
      return NextResponse.json({ accounts: [], readiness: "unconfigured" });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ accounts: (data ?? []).map(redact) });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: orgId } = await params;
  if (!UUID_RE.test(orgId)) {
    return NextResponse.json({ error: "Invalid organization id." }, { status: 400 });
  }
  const parsed = await parseJsonBody(request, SaveMerchantAccountBody, { refusals: SAVE_MERCHANT_ACCOUNT_REFUSALS });
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  if (!(await currentUserCanAccessOrg(supabase, orgId))) {
    return NextResponse.json({ error: "Not authorized." }, { status: 403 });
  }
  const composed = await composePayments({ supabase, organizationId: orgId });
  if (!composed.ok) {
    return NextResponse.json({ error: composed.message, reason: composed.code }, { status: composed.status });
  }
  try {
    const saved = await composed.data.payments.saveMerchantAccount(parsed.data);
    if (!saved.ok) {
      return NextResponse.json(
        { error: saved.message, reason: saved.code, ...(saved.field ? { field: saved.field } : {}) },
        { status: saved.status }
      );
    }
    return NextResponse.json({
      status: "success",
      message: saved.data.message,
      accountId: saved.data.accountId,
      changed: saved.data.changed,
    });
  } finally {
    await composed.data.dispose();
  }
}
