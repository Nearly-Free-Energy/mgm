import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeErpnext } from "@/lib/erpnext/compose";
import { INVALID_ORGANIZATION, failureAnswer, selectionAnswer } from "@/lib/erpnext/responses";
import { SaveSelectionBody } from "@/lib/erpnext/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PUT /api/organizations/[id]/erpnext/selection — what MGM records in the
 * organization's books, whole, as `erpnext.save-selection` (RFC #494 § 3.1,
 * § 6.3; the decisions of 14 December 2026 on #494, item 4).
 *
 * The body is SaveSelectionBody (`@/lib/erpnext/schemas`): `customers_mode`
 * (off or on), `invoices_mode` (off or draft) and, optionally,
 * `cutover_date` (left out for none).
 *
 *   1. composeErpnext checks the session (getUser), the caller's access to
 *      the organization and ERPNext's gate (401, 403, 409
 *      `erpnext_disabled`, 503), before anything else runs.
 *   2. fn_erpnext_save_selection, with the caller's own client, checks the
 *      same again and then the selection: a saved connection (409
 *      `erpnext_not_connected`), one that passed its test to turn anything
 *      on (409 `erpnext_not_verified`), customers on, a cut-over date and a
 *      saved mapping for invoices (400 `erpnext_invoices_need_customers`,
 *      400 `erpnext_cutover_required`, 409 `erpnext_mapping_required`).
 *
 * Nothing here reaches the service role or the books. The same selection
 * again changes nothing, so the action declares repeat "safe".
 *
 * Response: 200 `{ customers_mode, invoices_mode, cutover_date, message,
 * signals: true }`, or `{ error, code, field? }`.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: organizationId } = await params;
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json(INVALID_ORGANIZATION.body, { status: INVALID_ORGANIZATION.status });
  }
  const parsed = await parseJsonBody(request, SaveSelectionBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const composed = await composeErpnext({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const saved = await composed.data.erpnext.saveSelection(parsed.data);
    const answer = saved.ok ? selectionAnswer(saved.data) : failureAnswer(saved);
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
