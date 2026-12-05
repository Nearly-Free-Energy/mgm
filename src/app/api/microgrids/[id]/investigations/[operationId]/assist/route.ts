import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserAccess } from "@/lib/auth/access";
import { createFmt } from "@/lib/gui/fmt";
import { hostContext } from "@/lib/gui/host/server/access";
import { hostReadPort } from "@/lib/gui/host/server/harness-read";
import { assistedStep } from "@/lib/operations/assisted-compose";
import { investigationProjection } from "@/lib/operations/assisted-projection";
import { composeOperations } from "@/lib/operations/compose";
import { assistedAnswer, failureAnswer } from "@/lib/operations/responses";
import { AssistInvestigationBody } from "@/lib/operations/schemas";
import { callerOf } from "@/lib/runtime/caller";
import { createClient } from "@/lib/supabase/server";
import { parseJsonBody } from "@/lib/validation/parse-body";

/**
 * The longest the host lets this one request run, in seconds: the loop's
 * own limit is 120 s (ADR-009 decision 6) and the host's function limit is
 * taken to be 300 s, which is NOT VERIFIED: on Vercel Hobby it holds only
 * with Fluid compute on (60 s without), and the project's settings cannot be
 * read from here. The release check is in docs/releasing.md, "Deploying an
 * asset": if the limit where the installation runs is lower, lower this, the
 * loop's limit and the run record's stale margin, which is the 300 s limit
 * plus a margin (migration 20261130120000 item 6a), together. It is set on
 * this route and no other of the plugin's: a start, a continue and a cancel are
 * short, and assist/__tests__/route.test.ts pins that.
 */
export const maxDuration = 300;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/microgrids/[id]/investigations/[operationId]/assist: one assisted
 * run of a running investigation, as `operations.assist-investigation`
 * (#133 A3-8, A3-12; ADR-009 decisions 1, 3, 5 and 6). The page shows the run,
 * its source and the cap (A3-10, `operations.investigation-run`). The harness
 * is the installation's model provider's while one is registered (only while
 * its key and model are set), and the scripted double, which proposes what the
 * deterministic investigator computes and sends nothing, while none is
 * (`assisted-model.ts`). The route is released with the rest of the plugin's
 * (released-routes.ts) because an action must name a released route; the
 * plugin and the assistant are both off until an organization turns them on.
 *
 * Human only: the session is the person's own. An agent client is refused
 * (403 `operations_agent_refused`) here as well as by middleware, which lets
 * an agent client call only AGENT_ROUTES (four GETs). Nothing about an
 * assistant widens what an agent client reaches.
 *
 * The body is AssistInvestigationBody (`@/lib/operations/schemas`):
 * `{ confirmation }`, the ceremony's confirmation as the host sends it, whose
 * `digest` is that of the step `prepare` returned (#411). A request without
 * it, with an empty body or with a stale one starts no run: 428
 * `operations_assist_confirmation_required`, or 409 `operations_assist_step_changed`
 * (which the action prepares again on). The check comes after the assistant's
 * gate and before anything is captured, read or sent (`assistedStep`). A
 * terminal `--yes` cannot supply it, since a ceremony needs an interactive
 * terminal; a script that asks `prepare` for the digest and sends it is a
 * client that chose to, as with the billing close.
 *
 * Order: the ids and body, the session (getUser), the microgrid's
 * organization through the caller's client, composeOperations (the person's
 * access and the operations gate: 409 `operations_disabled`), then
 * assistedStep (`@/lib/operations/assisted-compose`): the assistant plugin's
 * gate (409 `assistant_disabled`), the investigation checked against the
 * path's microgrid (404 `operations_not_found`), capture when nothing is
 * stored, the one run reserved in the database (409 `agent_run_exists` for a
 * second, `agent_run_cap_reached` past the organization's day), the harness
 * with the gate asked again before every model call, and the proposal
 * written through the capability, so the database checks its form and every
 * citation. Every read the harness makes goes through the host's reader over
 * this request's session (hostReadPort), after the assistant gate again.
 * A stop of any kind leaves the investigation running (200 `outcome:
 * "stopped"`): the person continues it, which stores the standard result,
 * or cancels it.
 *
 * Two requests at once, or a second click, make one run and one result: the
 * database refuses the second reservation. The action declares repeat "safe".
 *
 * Response: 200 `{ investigation_id, status, failure_code, outcome, message,
 * href, run_recorded? }` with `outcome` `completed`, `stopped` (with
 * `stop_reason` and `refusal`), or, when the capture ended it or found the
 * day not over, `failed` or `waiting`; or `{ error, code, field?, reason? }`,
 * with `investigation_id` and `href` when the investigation was read as
 * running and a step after that refused: it is then still running.
 *
 * No per-person limiter on harness reads: ADR-009 decision 6 bounds a run by
 * its tool-call budget (8 tool calls, shared with `investigate_stored`), one
 * run per investigation and the organization's 24-hour cap in the database,
 * besides its model-call, wall-clock, token and cost caps, and names no
 * per-person limit. If that proves too loose, client-limits.ts (which counts no browser session) is where one
 * would go.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; operationId: string }> }
): Promise<NextResponse> {
  const { id: microgridId, operationId } = await params;
  if (!UUID_RE.test(microgridId)) {
    return NextResponse.json({ error: "Invalid microgrid id — expected UUID", code: "operations_invalid_microgrid_id" }, { status: 400 });
  }
  if (!UUID_RE.test(operationId)) {
    return NextResponse.json({ error: "Invalid investigation id — expected UUID", code: "operations_invalid_operation_id" }, { status: 400 });
  }
  // An empty body is `{}`, which has no confirmation and is refused for that (428), not as bad JSON.
  const parsed = await parseJsonBody(request, AssistInvestigationBody, { whenEmpty: {} });
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized", code: "operations_unauthenticated" }, { status: 401 });
  }
  // The second fence: only the person's own session runs the assistant on an investigation.
  const caller = callerOf(supabase);
  if (caller.kind === "agent") {
    return NextResponse.json(
      { error: "An assistant cannot ask the assistant. Use the investigation's page.", code: "operations_agent_refused" },
      { status: 403 }
    );
  }
  const { data: microgrid, error } = await supabase
    .from("microgrids")
    .select("id, communities!inner(org_id)")
    .eq("id", microgridId)
    .maybeSingle<{ id: string; communities: { org_id: string } }>();
  if (error) {
    return NextResponse.json(
      { error: "The microgrid could not be read right now. Try again shortly.", code: "operations_unavailable" },
      { status: 503 }
    );
  }
  if (!microgrid) {
    return NextResponse.json({ error: "Microgrid not found.", code: "operations_microgrid_not_found" }, { status: 404 });
  }
  const organizationId = microgrid.communities.org_id;

  const composed = await composeOperations({ supabase, organizationId });
  if (!composed.ok) {
    const answer = failureAnswer(composed);
    return NextResponse.json(answer.body, { status: answer.status });
  }
  try {
    // The host's context for this request: the session was checked with getUser() above and again by
    // composeOperations, and every client the reader opens is a new one from createClient.
    const host = hostContext(await getCurrentUserAccess(supabase), request.headers, {
      newClient: createClient,
      makeFmt: (locale) => createFmt({ locale }),
      caller,
    });
    if (!host.ok) {
      return NextResponse.json({ error: host.message, code: "operations_forbidden" }, { status: host.status });
    }
    const stepped = await assistedStep({
      supabase,
      organizationId,
      operations: composed.data.operations,
      operationId,
      microgridId,
      reads: hostReadPort(host.ctx, organizationId, { project: investigationProjection }),
      confirmation: parsed.data.confirmation,
      signal: request.signal,
    });
    const answer = stepped.ok
      ? assistedAnswer(stepped.data)
      : failureAnswer(
          stepped.failure,
          stepped.investigationId === null
            ? null
            : { investigationId: stepped.investigationId, microgridId, continued: true }
        );
    return NextResponse.json(answer.body, { status: answer.status });
  } finally {
    await composed.data.dispose();
  }
}
