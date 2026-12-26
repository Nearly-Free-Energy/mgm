import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeErpnextReader } from "@/lib/erpnext/compose";
import { documentUrl } from "@/lib/erpnext/document-link";
import { DOCUMENT_NOT_RECORDED, DOCUMENT_URL_REFUSED, INVALID_ORGANIZATION, INVALID_POSTING, failureAnswer } from "@/lib/erpnext/responses";
import { postingsHref, setupHref } from "@/lib/erpnext/surface/names";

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
 *
 * The postings page's link is loaded by the browser itself (openLink), so a
 * refusal of a request that asks for HTML (a page navigation's Accept)
 * would leave MGM for a page of JSON. Such a request is sent back instead,
 * with a 303 and no caching, to the page that explains its state: the
 * postings that need attention for 401, 403 and 404 (the page itself asks
 * for a sign-in, refuses the organization, or says the document is gone),
 * and the setup page, which shows the saved address, for 409. A request
 * that does not ask for HTML gets the JSON answer above; a malformed id
 * always does, since no page can be named for it.
 */
/** Whether the request is a page navigation, which asks for HTML. */
const wantsPage = (request: NextRequest) => (request.headers.get("accept") ?? "").includes("text/html");

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; postingId: string }> }
): Promise<NextResponse> {
  const { id: organizationId, postingId } = await params;
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json(INVALID_ORGANIZATION.body, { status: INVALID_ORGANIZATION.status });
  }
  if (!UUID_RE.test(postingId)) {
    return NextResponse.json(INVALID_POSTING.body, { status: INVALID_POSTING.status });
  }

  /** A refusal: JSON, or a page navigation sent back to the page that explains it. */
  const refuse = (answer: { status: number; body: unknown }): NextResponse => {
    if (!wantsPage(request)) return NextResponse.json(answer.body, { status: answer.status });
    const page = answer.status === 409 ? setupHref(organizationId) : postingsHref(organizationId, { show: "attention" });
    return new NextResponse(null, {
      status: 303,
      headers: { Location: new URL(page, request.nextUrl.origin).toString(), "Cache-Control": "no-store" },
    });
  };

  const supabase = await createClient();
  const composed = await composeErpnextReader({ supabase, organizationId });
  if (!composed.ok) return refuse(failureAnswer(composed));
  try {
    const posting = await composed.data.erpnext.getPosting(postingId);
    if (!posting.ok) return refuse(failureAnswer(posting));
    const p = posting.data;
    if (!p || !p.remote_name || !p.remote_doctype || p.last_error_code === "remote_missing") return refuse(DOCUMENT_NOT_RECORDED);
    const setup = await composed.data.erpnext.readSetup();
    if (!setup.ok) return refuse(failureAnswer(setup));
    const url = setup.data.connection ? documentUrl(setup.data.connection.base_url, p.remote_doctype, p.remote_name) : null;
    if (!url) return refuse(DOCUMENT_URL_REFUSED);
    return new NextResponse(null, {
      status: 302,
      headers: { Location: url, "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" },
    });
  } finally {
    await composed.data.dispose();
  }
}
