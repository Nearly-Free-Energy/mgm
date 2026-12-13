/**
 * GET /api/communities/[id]/payment/override — read the community override
 * (if any), the community's organization and name. Redacted: never secrets.
 *
 * PUT — choose the merchant account the community uses:
 * { merchantAccountId: string | null } (SetCommunityOverrideBody in
 * src/lib/payments/schemas.ts), the action payments.set-community-account.
 * An explicit override (even a broken one, or one naming no account) wins
 * over the org default; a broken override errors at checkout instead of
 * silently falling back.
 *
 * DELETE — clear the override, so the community inherits the organization
 * default again: the action payments.clear-community-account, a typed
 * action. The body is ClearCommunityOverrideBody, and an empty one is read
 * as `{}`. The route checks the confirmation on every request:
 *   - no `confirmation`: 428 `payments_override_confirmation_required`,
 *     naming the community to type. Nothing is cleared.
 *   - a name that is not the community's, or none typed: 428
 *     `payments_override_name_mismatch`.
 *   - a community with no name to type: 409 `payments_override_unnamed`.
 * The GUI host sends the name typed in its step, and the Payment accounts
 * page (MerchantSettings) the name its dialog asked for.
 *
 * Both writes are the Payments capability's setCommunityOverride, which
 * runs while Payments is off, since choosing a community's account is
 * configuration (docs/payments-rollout.md; each handler's PaymentExemption
 * in src/lib/runtime/__tests__/route-rules.ts). Either answers 200
 * { status: "success" }, also when the community already uses what was
 * asked, writing nothing then.
 */
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { currentUserCanAccessOrg } from "@/lib/auth/access";
import { composePayments } from "@/lib/payments/compose";
import type { CommunityOverrideInput } from "@/lib/payments/repository";
import {
  ClearCommunityOverrideBody,
  SET_COMMUNITY_OVERRIDE_REFUSALS,
  SetCommunityOverrideBody,
} from "@/lib/payments/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";
import { typedNameMatches } from "@/lib/validation/typed-name";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** The community as the caller's own client reads it; null when it cannot. */
async function loadCommunity(
  supabase: Supabase,
  communityId: string
): Promise<{ orgId: string; name: string | null } | null> {
  const { data } = await supabase
    .from("communities")
    .select("id, org_id, name")
    .eq("id", communityId)
    .maybeSingle<{ id: string; org_id: string; name: string | null }>();
  return data ? { orgId: data.org_id, name: data.name } : null;
}

/** Composes Payments for the organization and sets or clears the community's override. */
async function writeOverride(
  supabase: Supabase,
  orgId: string,
  communityId: string,
  input: CommunityOverrideInput
): Promise<NextResponse> {
  const composed = await composePayments({ supabase, organizationId: orgId });
  if (!composed.ok) {
    return NextResponse.json({ error: composed.message, reason: composed.code }, { status: composed.status });
  }
  try {
    const written = await composed.data.payments.setCommunityOverride(communityId, input);
    if (!written.ok) {
      return NextResponse.json(
        { error: written.message, reason: written.code, ...(written.field ? { field: written.field } : {}) },
        { status: written.status }
      );
    }
    return NextResponse.json({ status: "success" });
  } finally {
    await composed.data.dispose();
  }
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: communityId } = await params;
  if (!UUID_RE.test(communityId)) {
    return NextResponse.json({ error: "Invalid community id." }, { status: 400 });
  }
  const supabase = await createClient();
  const community = await loadCommunity(supabase, communityId);
  if (!community) {
    return NextResponse.json({ error: "Community not found." }, { status: 404 });
  }
  if (!(await currentUserCanAccessOrg(supabase, community.orgId))) {
    return NextResponse.json({ error: "Community not found." }, { status: 404 });
  }
  const { data: override } = await supabase
    .from("community_payment_overrides")
    .select("id, merchant_account_id, created_at, updated_at")
    .eq("community_id", communityId)
    .maybeSingle<{ id: string; merchant_account_id: string | null; created_at: string; updated_at: string }>();
  return NextResponse.json({ override: override ?? null, orgId: community.orgId, communityName: community.name?.trim() || null });
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: communityId } = await params;
  if (!UUID_RE.test(communityId)) {
    return NextResponse.json({ error: "Invalid community id." }, { status: 400 });
  }
  const parsed = await parseJsonBody(request, SetCommunityOverrideBody, { refusals: SET_COMMUNITY_OVERRIDE_REFUSALS });
  if (!parsed.ok) return parsed.response;
  const supabase = await createClient();
  const community = await loadCommunity(supabase, communityId);
  if (!community) {
    return NextResponse.json({ error: "Community not found." }, { status: 404 });
  }
  if (!(await currentUserCanAccessOrg(supabase, community.orgId))) {
    return NextResponse.json({ error: "Not authorized." }, { status: 403 });
  }
  return writeOverride(supabase, community.orgId, communityId, {
    action: "set",
    merchantAccountId: parsed.data.merchantAccountId,
  });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: communityId } = await params;
  if (!UUID_RE.test(communityId)) {
    return NextResponse.json({ error: "Invalid community id." }, { status: 400 });
  }
  // A DELETE often has no body; an empty one is read as `{}`, which asks for the name.
  const parsed = await parseJsonBody(request, ClearCommunityOverrideBody, { whenEmpty: {} });
  if (!parsed.ok) return parsed.response;
  const supabase = await createClient();
  const community = await loadCommunity(supabase, communityId);
  if (!community) {
    return NextResponse.json({ error: "Community not found." }, { status: 404 });
  }
  if (!(await currentUserCanAccessOrg(supabase, community.orgId))) {
    return NextResponse.json({ error: "Not authorized." }, { status: 403 });
  }
  const name = community.name?.trim();
  if (!name) {
    return NextResponse.json(
      { error: "Unnamed entity cannot be typed-to-confirm.", code: "payments_override_unnamed" },
      { status: 409 }
    );
  }
  const { confirmation } = parsed.data;
  const typeTheName = `Type the community's name, ${name}, to clear its payment account.`;
  if (!confirmation) {
    return NextResponse.json(
      { error: typeTheName, code: "payments_override_confirmation_required" },
      { status: 428 }
    );
  }
  if (!typedNameMatches(confirmation.typed, name)) {
    return NextResponse.json(
      { error: typeTheName, code: "payments_override_name_mismatch", field: "confirmation" },
      { status: 428 }
    );
  }
  return writeOverride(supabase, community.orgId, communityId, { action: "clear" });
}
