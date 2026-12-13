import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRoles, rolesIncludeStaff } from "@/lib/auth/access";
import { endTenantConnectedApp, type EndAppOutcome } from "@/lib/auth/connected-apps";
import {
  composeCommunityManagement,
  type CommunityManagementError,
} from "@/lib/community-management";
import { EndTenantAppBody } from "@/lib/community-management/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

/**
 * POST /api/tenants/[id]/access/[accessId]/apps/end — end one connected app
 * of the person holding this access to the unit (#273), from the tenant
 * record's access list, as `community.end-tenant-app`: every session of the
 * app, and the person's consent, so the next sign-in asks again. The person
 * is named by their access row, never by a user id.
 *
 * Body: EndTenantAppBody, `{ client_id, confirmation? }`.
 *
 * Checks, in order: a signed-in caller (401) holding a staff row (403
 * before anything else is read, so a person whose rows are all tenant rows
 * learns nothing about a unit); the ids and the body (400); the unit and its
 * organization, read with the caller's own client as
 * POST /api/tenants/[id]/access reads them; composeCommunityManagement
 * (session, organization access and the community-management gate). Then
 * fn_client_app_end_for_tenant_access on the caller's own client decides
 * and ends in one transaction: only a person whose rows are all tenant rows,
 * on a unit whose microgrid the caller can access, while community
 * management is on (which the function asks again, since a signed-in caller
 * can call it directly). A tenant who also holds a staff row is reached
 * only from the Users page: for them the function ends nothing and answers
 * 200 with 0 and false, as for a person with nothing connected, so the
 * answer does not say who holds a staff row. The service role is not used. Ending an app is
 * allowed while the tenant app is off, as removing access is.
 *
 * Answers: 200 `{ sessions_ended, consent_revoked }`; a second end answers
 * 200 with 0 and false. 409 `tenant_own_app` for the caller's own row.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FORBIDDEN_COPY = "You do not have permission to manage access to this unit.";

function mapError(error: CommunityManagementError): NextResponse {
  const { status, code, message, field, reason } = error;
  return NextResponse.json(
    {
      error: message,
      code,
      ...(field !== undefined ? { field } : {}),
      ...(reason !== undefined ? { reason } : {}),
    },
    { status }
  );
}

const forbidden = () =>
  NextResponse.json({ error: FORBIDDEN_COPY, code: "forbidden", reason: "forbidden" }, { status: 403 });
const tenantNotFound = () =>
  NextResponse.json({ error: "Tenant not found", code: "tenant_not_found" }, { status: 404 });

function answer(result: EndAppOutcome): NextResponse {
  switch (result.outcome) {
    case "ended":
      return NextResponse.json(
        { sessions_ended: result.sessionsEnded, consent_revoked: result.consentRevoked },
        { status: 200 }
      );
    case "self":
      return NextResponse.json(
        { error: "Revoke your own apps from Connected apps.", code: "tenant_own_app" },
        { status: 409 }
      );
    case "tenant_not_found":
      return tenantNotFound();
    case "access_not_found":
      return NextResponse.json(
        { error: "This address no longer has access to this unit.", code: "access_not_found" },
        { status: 404 }
      );
    case "disabled":
      // The composer's answer for the same state, asked again by the function.
      return NextResponse.json(
        {
          error:
            "Community management is disabled for this organization. Enable it in Settings → Plugins; existing records are preserved.",
          code: "community_management_disabled",
        },
        { status: 409 }
      );
    case "forbidden":
      return forbidden();
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; accessId: string }> }
): Promise<NextResponse> {
  const { id, accessId } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required.", code: "tenant_unauthenticated" }, { status: 401 });
  }
  if (!rolesIncludeStaff(await getCurrentUserRoles(supabase, user))) return forbidden();

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      { error: "Invalid tenant ID — expected UUID", code: "tenant_invalid_id" },
      { status: 400 }
    );
  }
  if (!UUID_RE.test(accessId)) {
    return NextResponse.json(
      { error: "Invalid access ID — expected UUID", code: "tenant_access_invalid_id" },
      { status: 400 }
    );
  }
  const parsed = await parseJsonBody(request, EndTenantAppBody);
  if (!parsed.ok) return parsed.response;

  const { data: tenant } = await supabase
    .from("tenants")
    .select("id, microgrid_id")
    .eq("id", id)
    .maybeSingle<{ id: string; microgrid_id: string }>();
  if (!tenant) return tenantNotFound();

  const { data: microgrid } = await supabase
    .from("microgrids")
    .select("id, communities!inner(org_id)")
    .eq("id", tenant.microgrid_id)
    .maybeSingle<{ id: string; communities: { org_id: string } }>();
  if (!microgrid) return forbidden();

  const composed = await composeCommunityManagement({
    supabase,
    organizationId: microgrid.communities.org_id,
  });
  if (!composed.ok) return mapError(composed);

  try {
    let result: EndAppOutcome;
    try {
      result = await endTenantConnectedApp(supabase, id, accessId, parsed.data.client_id);
    } catch {
      return NextResponse.json(
        { error: "Could not end this app. Retry the request.", code: "tenant_end_app_failed" },
        { status: 500 }
      );
    }
    if (result.outcome === "ended") {
      // Server log only, with ids.
      console.info(
        JSON.stringify({
          event: "connected_app.ended_from_tenant_access",
          tenant_id: id,
          access_id: accessId,
          client_id: parsed.data.client_id,
          actor_id: composed.data.scope.userId,
          sessions_ended: result.sessionsEnded,
          consent_revoked: result.consentRevoked,
          at: new Date().toISOString(),
        })
      );
    }
    return answer(result);
  } finally {
    await composed.data.dispose();
  }
}
