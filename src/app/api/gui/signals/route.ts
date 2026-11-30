import type { NextRequest } from "next/server";
import { agentSignals } from "@/lib/gui/host/server/agent-read";
import { hostOutcome, openHostRequest } from "@/lib/gui/host/server/http";
import { collectSignals } from "@/lib/gui/host/server/signals";

export const dynamic = "force-dynamic";

/**
 * GET /api/gui/signals?org=<id>: what contributed watchers report for the
 * signed-in person's organization. The session is checked with getUser()
 * before any watcher runs.
 *
 * One of the routes an agent client may call (AGENT_ROUTES in
 * @/lib/runtime/agent-routes). It must name the organization, and gets,
 * behind the assistant plugin's gate for it, only the signals of watchers on
 * ASSISTANT_READS that an agent client may read, as AssistantSignals
 * (agentSignals in @/lib/gui/host/server/agent-read).
 */
export async function GET(request: NextRequest) {
  const host = await openHostRequest(request.headers, { agent: "signals" });
  if (!host.ok) return host.response;
  const org = request.nextUrl.searchParams.get("org");
  if (host.ctx.caller.kind === "agent") return hostOutcome(await agentSignals(host.ctx, org));
  return hostOutcome(await collectSignals(host.ctx, { requested: org }));
}
