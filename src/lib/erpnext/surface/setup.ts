import "server-only";

/**
 * The loader of the `erpnext.setup` view (RFC #494 § 6.3): the
 * organization's connection, selection, mapping, the job's last run and
 * the postings' counts.
 *
 * Read through `composeErpnextReader`, which settles the session and the
 * caller's access and asks no plugin gate, so the page stays readable while
 * ERPNext is off; the host then shows the gate's notice and the actions
 * disabled, as their routes refuse them (409). The connection is read
 * without its secret, which no API role reads. The organization's
 * microgrids are counted with the person's own client (./reads.ts).
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { composeErpnextReader } from "../compose";
import { readMicrogrids } from "./reads";
import { ERPNEXT_PAGE_REFUSALS, erpnextLoadRefusal } from "./refusals";
import { buildSetupModel } from "./setup-model";

export async function loadSetup(req: SurfaceRequest): Promise<Loaded<LoadedModel<"record">>> {
  const composed = await composeErpnextReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return erpnextLoadRefusal(composed);
  try {
    const [setup, counts] = await Promise.all([composed.data.erpnext.readSetup(), composed.data.erpnext.countPostings()]);
    if (!setup.ok) return erpnextLoadRefusal(setup);
    if (!counts.ok) return erpnextLoadRefusal(counts);
    let microgridCount: number;
    try {
      microgridCount = (await readMicrogrids(req.supabase, req.organizationId)).length;
    } catch {
      return ERPNEXT_PAGE_REFUSALS.unavailable;
    }
    return {
      ok: true,
      model: buildSetupModel({ organizationId: req.organizationId, setup: setup.data, counts: counts.data, microgridCount, fmt: req.fmt }),
    };
  } finally {
    await composed.data.dispose();
  }
}
