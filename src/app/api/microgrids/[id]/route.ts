import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { currentUserCanAccessMicrogrid } from "@/lib/auth/access";
import {
  composeCommunityManagement,
  type CommunityManagementError,
} from "@/lib/community-management";
import {
  DeleteMicrogridBody,
  UPDATE_MICROGRID_REFUSALS,
  UpdateMicrogridBody,
} from "@/lib/community-management/schemas";
import { deleteFailureCode } from "@/lib/community-management/delete-codes";
import { countEntityDescendants } from "@/lib/entity-descendants";
import { gateRoute } from "@/lib/runtime/gate";
import { parseJsonBody } from "@/lib/validation/parse-body";
import { typedNameMatches } from "@/lib/validation/typed-name";
import {
  mapPgError,
  resolveActorRole,
  UUID_RE,
  type EntityDeleteLogPayload,
} from "@/lib/entity-deletion/shared";

function mapError(error: CommunityManagementError): NextResponse {
  const { ok, status, code, message, field, reason } = error;
  void ok;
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

/**
 * PATCH /api/microgrids/[id] — update a microgrid (#76), as
 * `community.update-microgrid`.
 *
 * Dirty-fields semantics: only keys present in body are applied. The body
 * is UpdateMicrogridBody (src/lib/community-management/schemas.ts), refused
 * with this route's own answers (UPDATE_MICROGRID_REFUSALS). Re-parenting
 * via `community_id` is NOT supported through this endpoint (it would be a
 * "move" feature, deferred): the schema refuses the key, which the route
 * ignored before it parsed with a schema.
 *
 * Released mutations route through the community-management Cordis
 * capability. The route resolves the parent organization needed for the
 * request-scoped composition; the capability re-validates scope, plugin
 * state, and organization access before writing.
 *
 * Validation: currency (if sent) must be valid ISO 4217 (422 on RangeError).
 * timezone (if sent) must be a valid IANA zone id — literal 'UTC' or an
 * Area/Location id that Intl.DateTimeFormat resolves; stored in canonical
 * form (422 otherwise, #357 — see src/lib/validation/timezone.ts).
 * Duplicate rename (same community → same name) → 409 with exact copy.
 * A currency change once any of the microgrid's billing periods is closed
 * → 409 `microgrid_currency_locked` on the currency field, as bills store
 * no currency and would be relabelled; the same currency again passes
 * (currencyChangeRefusal in src/lib/community-management/operations/
 * microgrids.ts says why, and what would move it into the database).
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await params;

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      { error: "Invalid microgrid id — expected UUID.", code: "microgrid_invalid_id" },
      { status: 400 }
    );
  }

  const parsed = await parseJsonBody(request, UpdateMicrogridBody, { refusals: UPDATE_MICROGRID_REFUSALS });
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const supabase = await createClient();
  const { data: microgrid } = await supabase
    .from("microgrids")
    .select("id, community_id, communities!inner(org_id)")
    .eq("id", id)
    .maybeSingle<{
      id: string;
      community_id: string;
      communities: { org_id: string };
    }>();
  if (!microgrid) {
    return NextResponse.json(
      { error: "Not authorized to update this microgrid.", code: "community_forbidden" },
      { status: 403 }
    );
  }

  const composed = await composeCommunityManagement({
    supabase,
    organizationId: microgrid.communities.org_id,
  });
  if (!composed.ok) return mapError(composed);

  try {
    const result = await composed.data.communityManagement.updateMicrogrid(
      id,
      body
    );
    if (!result.ok) return mapError(result);
    return NextResponse.json({ microgrid: result.data }, { status: 200 });
  } finally {
    await composed.data.dispose();
  }
}

// ══════════════════════════════════════════════════════════════════════════
// Entity deletion (#89) — see ./delete-preview/route.ts for the preview GET.
// ══════════════════════════════════════════════════════════════════════════

/**
 * DELETE /api/microgrids/[id] — delete a microgrid (#89).
 *
 * Authorization: super_admin OR org_manager with access to the microgrid's
 * parent org (AC-ROUTE-2 step 2).
 *
 * Cascade policy (trust-preview per AC-ROUTE-6): intentional data loss
 * warning per AC-ROUTE-8 — deleting a microgrid while a `draft` billing
 * period is active destroys in-progress meter readings + line items that
 * have not yet been finalized. This is acceptable: the blast-radius dialog
 * surfaces draft vs closed counts distinctly and the operator committed
 * to "destroy everything under {name}" by typing the name.
 *
 * Closed billing and billing with recorded payments are never deleted: the
 * database refuses the delete while the microgrid holds either (migration
 * 20261103160000), the delete preview reports it before the dialog opens,
 * and `mapPgError` turns a refusal here into a 409 that says why.
 *
 * Idempotency: first-delete wins, repeats 404 (AC-ROUTE-7).
 *
 * Confirmation: `community.delete-microgrid` is a typed action. The body is
 * DeleteMicrogridBody (src/lib/community-management/schemas.ts), and a
 * DELETE often has none, so an empty one is read as `{}`. The route checks
 * the confirmation on every request, as billing's period delete does:
 *   - no `confirmation`: 428 `microgrid_delete_confirmation_required`,
 *     naming the microgrid to type. Nothing is deleted.
 *   - a name that is not the microgrid's, or none typed: 428
 *     `microgrid_delete_name_mismatch`.
 * The GUI host sends the name typed in its step. No page deletes a
 * microgrid today; if one comes to (DeleteEntityButton), it sends the name
 * its dialog asked for.
 *
 * Revalidation (AC-UI-6): both `/communities/<community_id>` and
 * `/microgrids` layouts are busted.
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await params;

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      { error: "Invalid microgrid id — expected UUID.", code: "microgrid_invalid_id" },
      { status: 400 }
    );
  }

  // A DELETE often has no body; an empty one is read as `{}`, which asks for the name.
  const empty = (await request.clone().text()).trim() === "";
  const parsed = empty
    ? ({ ok: true, data: DeleteMicrogridBody.parse({}) } as const)
    : await parseJsonBody(request, DeleteMicrogridBody);
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();

  if (!(await currentUserCanAccessMicrogrid(supabase, id))) {
    return NextResponse.json(
      { error: "You do not have permission to delete this microgrid.", code: "community_forbidden" },
      { status: 403 }
    );
  }

  const { data: microgrid, error: fetchErr } = await supabase
    .from("microgrids")
    .select("id, name, community_id")
    .eq("id", id)
    .maybeSingle<{ id: string; name: string; community_id: string }>();

  if (fetchErr) {
    const mapped = mapPgError(fetchErr, "microgrid");
    return NextResponse.json(
      { error: mapped.message, code: deleteFailureCode("microgrid", mapped.failure) },
      { status: mapped.status }
    );
  }
  if (!microgrid) {
    return NextResponse.json(
      { error: "Microgrid not found.", code: "microgrid_not_found" },
      { status: 404 }
    );
  }
  const { data: parent } = await supabase
    .from("communities")
    .select("org_id")
    .eq("id", microgrid.community_id)
    .maybeSingle<{ org_id: string }>();
  if (parent) {
    const pluginGate = await gateRoute(supabase, {
      plugin: "community-management",
      target: { kind: "organization", id: parent.org_id },
      method: "DELETE",
    });
    if (pluginGate) return pluginGate;
  }
  if (!microgrid.name || !microgrid.name.trim()) {
    return NextResponse.json(
      { error: "Unnamed entity cannot be typed-to-confirm.", code: "microgrid_unnamed" },
      { status: 409 }
    );
  }
  const { confirmation } = parsed.data;
  const typeTheName = `Type the microgrid's name, ${microgrid.name.trim()}, to delete it.`;
  if (!confirmation) {
    return NextResponse.json(
      { error: typeTheName, code: "microgrid_delete_confirmation_required" },
      { status: 428 }
    );
  }
  if (!typedNameMatches(confirmation.typed, microgrid.name)) {
    return NextResponse.json(
      { error: typeTheName, code: "microgrid_delete_name_mismatch", field: "confirmation" },
      { status: 428 }
    );
  }

  const descendantCounts = await countEntityDescendants(supabase, "microgrid", id);

  const {
    data: { user },
  } = await supabase.auth.getUser();
  const actorRole = await resolveActorRole(supabase);
  if (!user || !actorRole) {
    return NextResponse.json(
      { error: "You do not have permission to delete this microgrid.", code: "community_forbidden" },
      { status: 403 }
    );
  }

  const { data: rowsDeleted, error: delErr } = await supabase.rpc(
    "fn_entity_delete_microgrid",
    { p_id: id }
  );

  if (delErr) {
    const mapped = mapPgError(delErr, "microgrid");
    return NextResponse.json(
      { error: mapped.message, code: deleteFailureCode("microgrid", mapped.failure) },
      { status: mapped.status }
    );
  }
  if ((rowsDeleted ?? 0) === 0) {
    return NextResponse.json(
      { error: "Microgrid not found.", code: "microgrid_not_found" },
      { status: 404 }
    );
  }

  const payload: EntityDeleteLogPayload = {
    event: "entity.delete",
    entity_kind: "microgrid",
    entity_id: id,
    entity_name: microgrid.name,
    actor_user_id: user.id,
    actor_role: actorRole,
    descendant_counts: descendantCounts,
    at: new Date().toISOString(),
  };
  console.info(JSON.stringify(payload));

  revalidatePath(`/communities/${microgrid.community_id}`, "layout");
  revalidatePath("/microgrids", "layout");

  return new NextResponse(null, { status: 204 });
}
