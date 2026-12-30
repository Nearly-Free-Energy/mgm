import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeErpnext } from "@/lib/erpnext/compose";
import { INVALID_ORGANIZATION, failureAnswer, testAnswer } from "@/lib/erpnext/responses";
import { TestConnectionBody } from "@/lib/erpnext/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Above the test's deadline for calling the books (TEST_DEADLINE_MS, 20
 * seconds, in src/lib/erpnext/capability.ts) plus the database reads before
 * it and the record after it. route.test.ts pins the margin; if either
 * changes, revisit the other.
 */
export const maxDuration = 30;

/**
 * POST /api/organizations/[id]/erpnext/test — test the organization's saved
 * ERPNext connection and record the result, as `erpnext.test-connection`
 * (RFC #494 § 5.1, § 14 amendment 10).
 *
 * The body is TestConnectionBody (`@/lib/erpnext/schemas`): `{}`.
 *
 *   1. composeErpnext checks the session (getUser), the caller's access to
 *      the organization and ERPNext's gate (401, 403, 409
 *      `erpnext_disabled`, 503), before anything else runs.
 *   2. The capability reads the saved mapping with the caller's own client,
 *      then the connection the same way (409 `erpnext_not_connected` when
 *      none is saved), and only then, on the service role, decrypts its
 *      secret bound to the version, address and key it read
 *      (fn_erpnext_connection_secret; 409 `erpnext_connection_changed` when
 *      it changed meanwhile).
 *   3. It signs in to the books and reads their setup, each call a read,
 *      within the test's deadline.
 *   4. It records the connection's result for the version read
 *      (fn_erpnext_connection_verified, with the caller as the actor),
 *      unless the failure says nothing certain about the setup.
 *   5. Only once the connection passes, it checks the saved mapping against
 *      the books within the same deadline (checkMapping,
 *      src/lib/erpnext/mapping-check.ts), each call a read. Nothing about
 *      the mapping is recorded: a mapping finding, a failed call, or
 *      anything else stopping the check leaves a passing connection
 *      recorded as verified.
 *
 * Every test calls the books again and may change what is recorded, so the
 * action declares repeat "unsafe".
 *
 * Response (testAnswer, src/lib/erpnext/responses.ts), each with the
 * mapping's part as `mapping` (`{ state, findings, error }`, state
 * `not_reached`, `not_saved` or `checked`): 200 `{ passed: true, findings:
 * [], recorded, mapping, message }`; 422 `{ passed: false, findings,
 * recorded, mapping, error, code: "erpnext_setup_incomplete" }` when the
 * books are not set up for MGM; 422 `{ ..., code:
 * "erpnext_mapping_incomplete" }` when the connection passed and the books
 * cannot take what the mapping names; 502 `{ passed: false, findings,
 * recorded, mapping, error, code: "erpnext_test_failed", stage, reason }`,
 * `stage` `connection` or `mapping`, when a call to the books failed; 503
 * `{ passed: false, findings, recorded, mapping, error, code:
 * "erpnext_test_unavailable", stage: "mapping" }` when the mapping's check
 * stopped on something unexpected after the connection's result was
 * recorded, or `{ error, code: "erpnext_test_unavailable" }` when the test
 * stopped on something unexpected before (each logged by the error's name
 * only); or `{ error, code, field? }`. Nothing the books said in words is in any of them.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: organizationId } = await params;
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json(INVALID_ORGANIZATION.body, { status: INVALID_ORGANIZATION.status });
  }
  const parsed = await parseJsonBody(request, TestConnectionBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const composed = await composeErpnext({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const tested = await composed.data.erpnext.testConnection();
    const answer = tested.ok ? testAnswer(tested.data) : failureAnswer(tested);
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
