import type { NextRequest } from "next/server";
import { AGENT_ONLY } from "@/lib/gui/host/server/agent";
import { agentPlaces } from "@/lib/gui/host/server/agent-places";
import { hostFailure, hostOutcome, openHostRequest } from "@/lib/gui/host/server/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/gui/agent/places: the agent listing (RFC #259 D1, recorded on
 * #259). Only an agent client calls it: anyone else is refused, 403
 * `gui_agent_only`. It lists the person's organizations where the assistant
 * plugin is on, each with its communities, microgrids and edges by id and
 * name, and the views and watchers an assistant may read there; no email
 * and no user id (agentPlaces in @/lib/gui/host/server/agent-places). The
 * session is checked with getUser() before anything is read, and the route
 * takes no parameters.
 *
 * Not released until the CLI's `mgm mcp` ships: GUI_HOST_API_ROUTES in
 * src/lib/mgm/released-routes.ts does not name it, so middleware answers
 * 404 for it before this runs.
 */
export async function GET(request: NextRequest) {
  const host = await openHostRequest(request.headers, { agent: "places" });
  if (!host.ok) return host.response;
  if (host.ctx.caller.kind !== "agent") return hostOutcome(AGENT_ONLY);
  if ([...request.nextUrl.searchParams.keys()].length > 0) {
    return hostFailure(400, "gui_bad_request", "The agent listing takes no parameters.");
  }
  return hostOutcome(await agentPlaces(host.ctx));
}
