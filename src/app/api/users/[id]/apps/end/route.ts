import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRoles, rolesIncludeStaff } from "@/lib/auth/access";
import { endStaffConnectedApp, type EndAppOutcome } from "@/lib/auth/connected-apps";
import { EndUserAppBody } from "@/lib/organization-directory/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

/**
 * POST /api/users/[id]/apps/end — end one of another person's connected
 * apps from the Users page (#273), as `org.end-user-app`: every session of
 * the app, and the person's consent, so the next sign-in asks again.
 *
 * Body: EndUserAppBody, `{ client_id, confirmation? }`.
 *
 * Checks, in order: a signed-in caller (getUser(), 401); a caller holding a
 * staff row (403 before anything else is read, so a person whose rows are
 * all tenant rows, or who holds none, learns nothing about anyone); the
 * person's id (400) and the body (400). Then fn_client_app_end_for_user on
 * the caller's own client decides and ends in one transaction: a super admin
 * reaches any other person the Users page lists, an org manager any other
 * org manager of their organizations and never a super admin. The service
 * role is not used.
 *
 * Answers: 200 `{ sessions_ended, consent_revoked }`; a second end answers
 * 200 with 0 and false. 409 `own_app` for the caller's own id: a person
 * revokes their own apps from Connected apps. 403 `forbidden` for anyone
 * the caller may not reach, a person who does not exist included.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FORBIDDEN_COPY = "You do not have permission to end this person's apps.";

const forbidden = () => NextResponse.json({ error: FORBIDDEN_COPY, code: "forbidden" }, { status: 403 });

function answer(result: EndAppOutcome): NextResponse {
  switch (result.outcome) {
    case "ended":
      return NextResponse.json(
        { sessions_ended: result.sessionsEnded, consent_revoked: result.consentRevoked },
        { status: 200 }
      );
    case "self":
      return NextResponse.json(
        { error: "Revoke your own apps from Connected apps.", code: "own_app" },
        { status: 409 }
      );
    default:
      // The per-user function raises nothing else it is not given; anything
      // it does is a refusal of the person.
      return forbidden();
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required.", code: "unauthenticated" }, { status: 401 });
  }
  const roles = await getCurrentUserRoles(supabase, user);
  if (!rolesIncludeStaff(roles)) return forbidden();

  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid user id — expected UUID.", code: "invalid_id" }, { status: 400 });
  }
  const parsed = await parseJsonBody(request, EndUserAppBody);
  if (!parsed.ok) return parsed.response;

  let result: EndAppOutcome;
  try {
    result = await endStaffConnectedApp(supabase, id, parsed.data.client_id);
  } catch {
    return NextResponse.json(
      { error: "Could not end this app. Retry the request.", code: "end_app_failed" },
      { status: 500 }
    );
  }

  if (result.outcome === "ended") {
    // Server log only, with ids.
    console.info(
      JSON.stringify({
        event: "connected_app.ended_by_admin",
        user_id: id,
        client_id: parsed.data.client_id,
        actor_id: user.id,
        sessions_ended: result.sessionsEnded,
        consent_revoked: result.consentRevoked,
        at: new Date().toISOString(),
      })
    );
  }
  return answer(result);
}
