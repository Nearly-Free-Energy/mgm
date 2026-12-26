import "server-only";

/**
 * The loader of the `erpnext.mapping` view (RFC #494 § 7): the stored
 * account mapping, and the books' own lists it is picked from, read live.
 *
 * Read through `composeErpnext`, the gated composer: the lists are read
 * from the books (listBookOptions, within OPTIONS_DEADLINE_MS, 7 seconds),
 * which decrypts the connection's secret on the service role after the
 * person is authorized, and the view is `cost: "vendor"`, so the host
 * leaves the tab out while ERPNext is off and this loader answers the
 * gate's 409 then, as saving the mapping would. The organization's
 * microgrids are read through community management's contract, which the
 * composer hands on (./labels.ts).
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { composeErpnext } from "../compose";
import { buildMappingModel, type ListsRead } from "./mapping-model";
import { readMicrogrids } from "./labels";
import { ERPNEXT_PAGE_REFUSALS, erpnextLoadRefusal } from "./refusals";

export async function loadMapping(req: SurfaceRequest): Promise<Loaded<LoadedModel<"record">>> {
  const composed = await composeErpnext({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return erpnextLoadRefusal(composed);
  try {
    const setup = await composed.data.erpnext.readSetup();
    if (!setup.ok) return erpnextLoadRefusal(setup);
    let lists: ListsRead = { state: "not_connected" };
    if (setup.data.connection) {
      const read = await composed.data.erpnext.listBookOptions();
      // A connection changed while its lists were read is said so, not
      // shown as never saved; one gone meanwhile is not connected.
      if (!read.ok && read.code !== "erpnext_connection_changed" && read.code !== "erpnext_not_connected") {
        return erpnextLoadRefusal(read);
      }
      lists = read.ok
        ? { state: "read", result: read.data }
        : read.code === "erpnext_connection_changed"
          ? { state: "changed" }
          : { state: "not_connected" };
    }
    let microgrids;
    try {
      microgrids = await readMicrogrids(composed.data.contracts);
    } catch {
      return ERPNEXT_PAGE_REFUSALS.unavailable;
    }
    return {
      ok: true,
      model: buildMappingModel({ organizationId: req.organizationId, setup: setup.data, lists, microgrids, fmt: req.fmt }),
    };
  } finally {
    await composed.data.dispose();
  }
}
