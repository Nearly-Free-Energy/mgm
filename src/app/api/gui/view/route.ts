import type { NextRequest } from "next/server";
import { agentView } from "@/lib/gui/host/server/agent-read";
import { hostFailure, hostOutcome, openHostRequest } from "@/lib/gui/host/server/http";
import { ORG_COOKIE } from "@/lib/gui/host/server/organization";
import { dispatchView } from "@/lib/gui/host/server/view";

export const dynamic = "force-dynamic";

/**
 * GET /api/gui/view?href=<page href>: one contributed view, for the signed-in
 * person. The session is checked with getUser() before any view is looked up.
 *
 * One of the routes an agent client may call (AGENT_ROUTES in
 * @/lib/runtime/agent-routes). It names the organization with
 * `&org=<id>`, and gets the view only through the assistant read interface,
 * behind the assistant plugin's gate for that organization (agentView in
 * @/lib/gui/host/server/agent-read): an AssistantView rather than the page's
 * model, and only for a view on ASSISTANT_READS that an agent client may
 * read. Any other caller's `org` is not read.
 *
 * The organization the person last used (the org cookie) is passed as a
 * hint, as renderView (src/lib/gui/host/server/render-view.tsx) passes it
 * for the page itself, so a client reload of a view whose path names no
 * organization, such as Today on "/" without ?org=, opens in the
 * organization the shell shows rather than the person's first. Like ?org=,
 * it only chooses among the organizations the person can see
 * (pickOrganization). If renderView stops passing it, stop here too.
 */
export async function GET(request: NextRequest) {
  const host = await openHostRequest(request.headers, { agent: "view" });
  if (!host.ok) return host.response;
  const href = request.nextUrl.searchParams.get("href");
  if (!href) return hostFailure(400, "gui_bad_request", "href is required.");
  if (host.ctx.caller.kind === "agent") {
    return hostOutcome(await agentView(host.ctx, href, request.nextUrl.searchParams.get("org")));
  }
  const preferred = request.cookies.get(ORG_COOKIE)?.value ?? null;
  return hostOutcome(await dispatchView(host.ctx, href, { preferred }));
}
