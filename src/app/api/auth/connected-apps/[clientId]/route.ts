/**
 * DELETE /api/auth/connected-apps/[clientId] — the person revokes one of
 * their own connected apps (#273, ADR-008 decision 4).
 *
 * Connected apps (Settings → Connected apps) calls this when the person
 * confirms Revoke. It asks Supabase Auth's `DELETE /user/oauth/grants` with
 * the person's own browser session, which deletes every session of that
 * client for the person and revokes their consent: the client's refresh
 * fails, and Supabase Auth and MGM's routes refuse its token at once. Its
 * access token keeps working at the database API until it expires
 * (ADR-008 decision 4). Signing in with the client again asks the person to
 * approve it on the consent page.
 *
 * Only the person's browser session may revoke, from MGM's own pages
 * (CLAUDE.md, "Callers and the session resolver"):
 *   - any Authorization header is refused before anything is read, so a
 *     client's token, which works at MGM's API routes, can never revoke the
 *     person's other apps (Supabase Auth refuses a client's token at the same
 *     endpoint from v2.198.0, decision 1);
 *   - the request must come from this site's own pages: middleware
 *     answers a cross-site or same-site request with 403
 *     `cross_site_request` before this route runs (ownPagesOnlyRefusal,
 *     #374), and the route also requires `Sec-Fetch-Site: same-origin`, or
 *     this site's Origin where that header is missing (fromThisSite), so a
 *     typed address or bookmark (`Sec-Fetch-Site: none`) or a request with
 *     neither header is refused here with `cross_site`;
 *   - the client createClient builds must be a browser session's
 *     (callerOf), and a cookie session whose token carries client_id, a
 *     client's token put in a cookie, is refused after getUser().
 * No service role: the list read and the revoke both go with the person's
 * own client. Staff and tenant-only people alike may revoke; nothing here
 * reads a role.
 *
 * Answers 204 with no body once Supabase Auth has revoked the grant.
 * Refusals: 403 `browser_only` for a bearer token or a client's caller,
 * 403 `cross_site` when fromThisSite says no (middleware answers a
 * cross-site request first, with `cross_site_request`), 422 `invalid_client_id`, 401 `unauthenticated`,
 * 404 `not_connected` when the person's own list (fn_client_grants_list)
 * holds no such app, and 502 `revoke_failed` when Supabase Auth answers
 * anything but success. Every answer is `Cache-Control: no-store`.
 */
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { callerOf } from "@/lib/runtime/caller";
import { fromThisSite } from "@/lib/auth/same-site";
import { listConnectedApps } from "@/lib/auth/connected-apps";

const NO_STORE = { "Cache-Control": "no-store" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function refusal(status: number, code: string, error: string): NextResponse {
  return NextResponse.json({ error, code }, { status, headers: NO_STORE });
}

function log(outcome: string, clientId: string, extra: Record<string, unknown> = {}) {
  const line = JSON.stringify({ event: "auth.connected_apps.revoke", outcome, client_id: clientId, ...extra });
  if (outcome === "revoked" || outcome === "not_connected") console.info(line);
  else console.error(line);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ clientId: string }> }
): Promise<NextResponse> {
  if (request.headers.has("authorization")) {
    return refusal(403, "browser_only", "Revoke apps from Connected apps in MGM, in your browser.");
  }
  if (!fromThisSite(request)) {
    return refusal(403, "cross_site", "Revoke apps from Connected apps in MGM.");
  }
  const { clientId: raw } = await params;
  if (!UUID.test(raw)) {
    return refusal(422, "invalid_client_id", "This app's id is not valid. Reload Connected apps and try again.");
  }
  const clientId = raw.toLowerCase();

  const supabase = await createClient();
  if (callerOf(supabase).kind !== "browser") {
    return refusal(403, "browser_only", "Revoke apps from Connected apps in MGM, in your browser.");
  }
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return refusal(401, "unauthenticated", "Sign in to MGM, then try again.");
  // getUser() answers for a client's token as for a browser session
  // (Supabase Auth v2.198.0 keeps GET /user open to client tokens), so the
  // token in the cookie is checked for the claim only a client's carries.
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims || claims.claims.sub !== user.id || "client_id" in claims.claims) {
    return refusal(401, "unauthenticated", "Sign in to MGM in this browser, then try again.");
  }

  // The person's own list decides whether there is anything to revoke, so
  // the answer for an app already revoked does not depend on what Supabase
  // Auth answers for a grant it no longer holds.
  let apps;
  try {
    apps = await listConnectedApps(supabase);
  } catch (error) {
    log("error", clientId, { step: "list", error: error instanceof Error ? error.message : String(error) });
    return refusal(502, "revoke_failed", "MGM could not revoke this app. Try again.");
  }
  if (!apps.some((app) => app.clientId === clientId)) {
    log("not_connected", clientId);
    return refusal(404, "not_connected", "This app is not connected to your account.");
  }

  const { error } = await supabase.auth.oauth.revokeGrant({ clientId });
  if (error) {
    const status = (error as { status?: number }).status;
    log("error", clientId, { step: "revoke", status: status ?? null, error: error.message });
    return refusal(502, "revoke_failed", "MGM could not revoke this app. Try again.");
  }
  log("revoked", clientId);
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}
