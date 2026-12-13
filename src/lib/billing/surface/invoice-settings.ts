import "server-only";

/**
 * The loader of the `billing.invoice-settings` view
 * (./invoice-settings-model.ts): a community's stored invoice prefix and
 * settings, with the action that saves them prefilled from what is stored.
 *
 * The community is read through the person's own client (row-level
 * security), as the Invoice branding page reads it; the host has resolved
 * the community's organization for the person first. If the communities
 * policy stops deciding on that organization, revisit what this shows.
 *
 * The view loads while billing is off, with the gate's notice and the save
 * disabled, as billing's other views of cost `db` do. A refusal carries
 * fixed copy, never a database message.
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { buildInvoiceSettingsModel } from "./invoice-settings-model";
import { isUuid } from "./period-history-model";

type Refusal = Extract<Loaded<never>, { ok: false }>;

export const INVOICE_SETTINGS_REFUSALS = {
  notFound: { ok: false, status: 404, message: "This community could not be found." },
  unavailable: { ok: false, status: 503, message: "Could not load this community's invoice settings right now. Try again shortly." },
} as const satisfies Record<string, Refusal>;

export async function loadInvoiceSettings(req: SurfaceRequest): Promise<Loaded<LoadedModel<"record">>> {
  // A community id that is not a UUID names no community; asked of the
  // database it would fail the uuid cast and read as unavailable.
  const id = req.params.id;
  if (!id || !isUuid(id)) return INVOICE_SETTINGS_REFUSALS.notFound;
  const { data: community, error } = await req.supabase
    .from("communities")
    .select("id, invoice_prefix, invoice_config")
    .eq("id", id)
    .maybeSingle<{ id: string; invoice_prefix: string | null; invoice_config: unknown }>();
  if (error) return INVOICE_SETTINGS_REFUSALS.unavailable;
  if (!community) return INVOICE_SETTINGS_REFUSALS.notFound;
  return {
    ok: true,
    model: buildInvoiceSettingsModel({
      communityId: community.id,
      prefix: community.invoice_prefix,
      config: community.invoice_config,
      fmt: req.fmt,
    }),
  };
}
