import "server-only";

/**
 * A grid tariff version as an entity of billing's own (`billing.grid-tariff`,
 * #310), and the prepare of deleting one (`billing.grid-tariff-delete`).
 *
 * Both read through the person's own client (row-level security):
 * grid_tariffs is FOR ALL on user_can_access_microgrid, and microgrids and
 * communities show the same organization to the same people, so a version
 * the caller cannot see resolves to no organization and the host answers
 * 404. If those policies stop deciding on the organization, revisit
 * gridTariffOrganization. A refusal carries fixed copy, never a database
 * message.
 */
import type { Ceremony } from "@/lib/gui/contract";
import type { InstallationRequest, Loaded, SurfaceRequest } from "@/lib/gui/surface";
import { gridTariffLabel } from "../grid-tariff-label";
import { isUuid } from "./period-history-model";

/** A grid tariff version, by its id: the id DELETE /api/microgrids/[id]/grid-tariffs/[tariffId] names. */
export const GRID_TARIFF_KIND = "billing.grid-tariff";

export const GRID_TARIFF_DELETE_ACTION = { id: "billing.grid-tariff-delete", title: "Delete a grid tariff version" } as const;

type Refusal = Extract<Loaded<never>, { ok: false }>;

export const GRID_TARIFF_DELETE_REFUSALS = {
  notFound: { ok: false, status: 404, message: "This grid tariff version could not be found." },
  unavailable: { ok: false, status: 503, message: "Could not load this grid tariff version right now. Try again shortly." },
} as const satisfies Record<string, Refusal>;

/**
 * The organization of the version's microgrid, or null when the caller
 * cannot see it. An id that is not a UUID names nothing: the host leaves
 * that check to the kind's resolver (resolveSegments in
 * src/lib/gui/host/server/entities.ts), and Postgres would refuse it
 * (22P02), which would read as unavailable rather than not found.
 */
export async function gridTariffOrganization(req: InstallationRequest, id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  const { data: tariff, error } = await req.supabase
    .from("grid_tariffs")
    .select("id, microgrid_id")
    .eq("id", id)
    .maybeSingle<{ id: string; microgrid_id: string }>();
  if (error) throw new Error("grid tariff unavailable");
  if (!tariff) return null;
  const { data: microgrid, error: microgridError } = await req.supabase
    .from("microgrids")
    .select("id, communities!inner(org_id)")
    .eq("id", tariff.microgrid_id)
    .maybeSingle<{ id: string; communities: { org_id: string } | { org_id: string }[] }>();
  if (microgridError) throw new Error("microgrid unavailable");
  const community = Array.isArray(microgrid?.communities) ? microgrid?.communities[0] : microgrid?.communities;
  return community?.org_id ?? null;
}

/**
 * The step before deleting a version: what goes, and its label to type,
 * which the route checks again. The version must be the path's microgrid's,
 * as the route requires.
 */
export async function prepareDeleteGridTariff(
  req: SurfaceRequest,
  input: { params: Record<string, string>; body?: unknown },
): Promise<Loaded<Ceremony>> {
  const { id, tariffId } = input.params;
  if (!id || !tariffId || !isUuid(id) || !isUuid(tariffId)) return GRID_TARIFF_DELETE_REFUSALS.notFound;
  const { data: tariff, error } = await req.supabase
    .from("grid_tariffs")
    .select("id, effective_from")
    .eq("id", tariffId)
    .eq("microgrid_id", id)
    .maybeSingle<{ id: string; effective_from: string }>();
  if (error) return GRID_TARIFF_DELETE_REFUSALS.unavailable;
  if (!tariff) return GRID_TARIFF_DELETE_REFUSALS.notFound;
  const label = gridTariffLabel(tariff);
  return {
    ok: true,
    model: {
      type: "ceremony",
      // The Rates page's dialog says the same (GridTariffEditor).
      statement: `Delete the grid tariff version taking effect on ${label}. Savings for its days will be worked out with the version before it, or not at all if there is none.`,
      facts: [{ label: "Takes effect on", value: req.fmt.date(tariff.effective_from) }],
      warnings: [],
      acknowledgements: [],
      typed: label,
    },
  };
}
