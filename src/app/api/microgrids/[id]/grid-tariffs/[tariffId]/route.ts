import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { gateRoute } from "@/lib/runtime/gate";
import { DeleteGridTariffBody } from "@/lib/billing/schemas";
import { gridTariffLabel, typeTheGridTariffLabel } from "@/lib/billing/grid-tariff-label";
import { parseJsonBody } from "@/lib/validation/parse-body";
import { typedNameMatches } from "@/lib/validation/typed-name";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * DELETE /api/microgrids/[id]/grid-tariffs/[tariffId]
 *
 * Removes one grid tariff version. Days it covered fall back to the previous
 * version, or to no tariff (their savings are then not valued).
 *
 * Access: the user's own RLS client only. The `grid_tariffs` FOR ALL policy
 * chains through `user_can_access_microgrid`; a row the caller cannot see
 * deletes nothing and answers 404, the same as a row that does not exist.
 *
 * Confirmation (#310): `billing.grid-tariff-delete` is a typed action. The
 * body is DeleteGridTariffBody (src/lib/billing/schemas.ts), and a DELETE
 * often has none, so an empty one is read as `{}`. After the session, the
 * plugin gate and the read of the version, the route checks the label
 * typed, the version's start date (gridTariffLabel):
 *   - no `confirmation`: 428 `grid_tariff_delete_confirmation_required`,
 *     naming the label to type. Nothing is deleted.
 *   - another label, or none typed: 428 `grid_tariff_delete_name_mismatch`.
 * The GUI host sends the label typed in its step, and the Rates page's
 * dialog (GridTariffEditor) the label it asked for.
 *
 * 204 on success; 400 bad id or body; 401 no session; 404 not found; 428 as above.
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; tariffId: string }> }
): Promise<NextResponse> {
  const { id: microgridId, tariffId } = await params;
  if (!UUID_RE.test(microgridId) || !UUID_RE.test(tariffId)) {
    return NextResponse.json({ error: "Invalid id — expected UUID." }, { status: 400 });
  }

  // A DELETE often has no body; an empty one is read as `{}`, which asks for the label.
  const parsed = await parseJsonBody(request, DeleteGridTariffBody, { whenEmpty: {} });
  if (!parsed.ok) return parsed.response;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const gate = await gateRoute(supabase, {
    plugin: "billing",
    target: { kind: "microgrid", id: microgridId },
    method: "DELETE",
    access: "write",
  });
  if (gate) return gate;

  const { data: tariff, error: readError } = await supabase
    .from("grid_tariffs")
    .select("id, effective_from")
    .eq("id", tariffId)
    .eq("microgrid_id", microgridId)
    .maybeSingle<{ id: string; effective_from: string }>();
  if (readError) {
    return NextResponse.json({ error: "Failed to delete grid tariff" }, { status: 500 });
  }
  if (!tariff) {
    return NextResponse.json({ error: "Grid tariff not found" }, { status: 404 });
  }

  const label = gridTariffLabel(tariff);
  const { confirmation } = parsed.data;
  if (!confirmation) {
    return NextResponse.json(
      { error: typeTheGridTariffLabel(label), code: "grid_tariff_delete_confirmation_required" },
      { status: 428 }
    );
  }
  if (!typedNameMatches(confirmation.typed, label)) {
    return NextResponse.json(
      { error: typeTheGridTariffLabel(label), code: "grid_tariff_delete_name_mismatch", field: "confirmation" },
      { status: 428 }
    );
  }

  const { data, error } = await supabase
    .from("grid_tariffs")
    .delete()
    .eq("id", tariffId)
    .eq("microgrid_id", microgridId)
    .select("id");

  if (error) {
    if (error.code === "42501" || error.message.includes("row-level security")) {
      return NextResponse.json(
        { error: "Not authorized to delete this grid tariff" },
        { status: 403 }
      );
    }
    return NextResponse.json({ error: "Failed to delete grid tariff" }, { status: 500 });
  }
  if (!data || data.length === 0) {
    return NextResponse.json({ error: "Grid tariff not found" }, { status: 404 });
  }

  return new NextResponse(null, { status: 204 });
}
