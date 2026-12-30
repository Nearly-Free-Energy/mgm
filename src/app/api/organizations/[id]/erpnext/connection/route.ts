import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeErpnext } from "@/lib/erpnext/compose";
import { INVALID_ORGANIZATION, failureAnswer, savedAnswer } from "@/lib/erpnext/responses";
import { SaveConnectionBody } from "@/lib/erpnext/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PUT /api/organizations/[id]/erpnext/connection — save the organization's
 * connection to its books, as `erpnext.save-connection` (RFC #494 § 4.3).
 *
 * The body is SaveConnectionBody (`@/lib/erpnext/schemas`): `base_url`,
 * `company`, `api_key` and, only when the person typed a new one,
 * `api_secret` (left out or blank keeps the saved secret).
 *
 *   1. composeErpnext checks the session (getUser), the caller's access to
 *      the organization and ERPNext's gate (401, 403, 409
 *      `erpnext_disabled`, 503), before anything else runs.
 *   2. fn_erpnext_save_connection, with the caller's own client, checks the
 *      same again and then the values, and saves them, the secret
 *      encrypted (400 with a `field` for a value it refuses, 409
 *      `erpnext_connection_in_use` for a change of address or company once
 *      something was recorded in the books).
 *
 * Nothing here reaches the service role or the books. A save that passes a
 * secret makes the connection unverified even when nothing else changed,
 * so the action declares repeat "unsafe".
 *
 * Response: 200 `{ base_url, company, version, verified, message }`, or
 * `{ error, code, field? }`. The secret is never answered.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: organizationId } = await params;
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json(INVALID_ORGANIZATION.body, { status: INVALID_ORGANIZATION.status });
  }
  const parsed = await parseJsonBody(request, SaveConnectionBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const composed = await composeErpnext({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const saved = await composed.data.erpnext.saveConnection(parsed.data);
    const answer = saved.ok ? savedAnswer(saved.data) : failureAnswer(saved);
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
