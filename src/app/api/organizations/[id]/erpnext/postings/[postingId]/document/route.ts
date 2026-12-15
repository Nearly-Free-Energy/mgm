import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeErpnextReader } from "@/lib/erpnext/compose";
import { documentUrl } from "@/lib/erpnext/document-link";
import { DOCUMENT_NOT_RECORDED, DOCUMENT_URL_REFUSED, INVALID_ORGANIZATION, INVALID_POSTING, failureAnswer } from "@/lib/erpnext/responses";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/organizations/[id]/erpnext/postings/[postingId]/document — open
 * the document MGM recorded for a posting in the books: the postings
 * page's "Open in ERPNext" link (RFC #494 § 6.3; ADR-012 D20).
 *
 * A read of stored rows only, through composeErpnextReader: it checks the
 * session (getUser) and the caller's access to the organization (401, 403)
 * and asks no plugin gate, so a recorded document still opens while
 * ERPNext is off, as the page that links it still lists it. It reads the
 * posting and the connection with the caller's own client, under their
 * staff read policies, and calls nothing: the browser goes to the books.
 *
 * Response: 302 to `<address>/app/customer/<name>` or
 * `<address>/app/sales-invoice/<name>` (documentUrl,
 * src/lib/erpnext/document-link.ts), with no referrer and no caching; 404
 * `erpnext_document_not_recorded` for a posting of another organization
 * (or none), one with no recorded name, or one the books no longer hold
 * (`remote_missing`); 409 `erpnext_url_refused` when the saved address
 * fails the books' URL check; 400 for a malformed id.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; postingId: string }> }
): Promise<NextResponse> {
  const { id: organizationId, postingId } = await params;
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json(INVALID_ORGANIZATION.body, { status: INVALID_ORGANIZATION.status });
  }
  if (!UUID_RE.test(postingId)) {
    return NextResponse.json(INVALID_POSTING.body, { status: INVALID_POSTING.status });
  }

  const supabase = await createClient();
  const composed = await composeErpnextReader({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    const posting = await composed.data.erpnext.getPosting(postingId);
    if (!posting.ok) {
      const answer = failureAnswer(posting);
      return NextResponse.json(answer.body, { status: answer.status });
    }
    const p = posting.data;
    if (!p || !p.remote_name || !p.remote_doctype || p.last_error_code === "remote_missing") {
      return NextResponse.json(DOCUMENT_NOT_RECORDED.body, { status: DOCUMENT_NOT_RECORDED.status });
    }
    const setup = await composed.data.erpnext.readSetup();
    if (!setup.ok) {
      const answer = failureAnswer(setup);
      return NextResponse.json(answer.body, { status: answer.status });
    }
    const url = setup.data.connection ? documentUrl(setup.data.connection.base_url, p.remote_doctype, p.remote_name) : null;
    if (!url) return NextResponse.json(DOCUMENT_URL_REFUSED.body, { status: DOCUMENT_URL_REFUSED.status });
    return new NextResponse(null, {
      status: 302,
      headers: { Location: url, "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" },
    });
  } finally {
    await composed.data.dispose();
  }
}
