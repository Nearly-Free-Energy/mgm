import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeErpnext } from "@/lib/erpnext/compose";
import { INVALID_ORGANIZATION, failureAnswer, mappingSavedAnswer } from "@/lib/erpnext/responses";
import { SaveMappingBody } from "@/lib/erpnext/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PUT /api/organizations/[id]/erpnext/mapping — save the organization's
 * account mapping, whole, as `erpnext.save-mapping` (RFC #494 § 7; the
 * decisions of 14 December 2026 on #494, item 3).
 *
 * The body is SaveMappingBody (`@/lib/erpnext/schemas`): the accounts, the
 * items, how a tier's line is written, the customers' group, territory and
 * whether their contact details go, and the lists `cost_centers` and
 * `tier_items`, each the whole of its kind.
 *
 *   1. composeErpnext checks the session (getUser), the caller's access to
 *      the organization and ERPNext's gate (401, 403, 409
 *      `erpnext_disabled`, 503), before anything else runs.
 *   2. fn_erpnext_save_mapping, with the caller's own client, checks the
 *      same again, then the values (400 with a `field`, a microgrid of
 *      another organization included), then that a connection is saved
 *      (409 `erpnext_not_connected`), and saves the mapping.
 *
 * Nothing here reaches the service role or the books: whether the books
 * hold what the mapping names is the connection test's to say. The same
 * mapping again changes nothing (20261214120000), so the action declares
 * repeat "safe".
 *
 * Response: 200 `{ version, cost_centers, tier_items, message }`, or
 * `{ error, code, field? }`.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: organizationId } = await params;
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json(INVALID_ORGANIZATION.body, { status: INVALID_ORGANIZATION.status });
  }
  const parsed = await parseJsonBody(request, SaveMappingBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const composed = await composeErpnext({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const saved = await composed.data.erpnext.saveMapping(parsed.data);
    const answer = saved.ok ? mappingSavedAnswer(saved.data) : failureAnswer(saved);
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
