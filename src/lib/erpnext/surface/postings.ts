import "server-only";

/**
 * The loader of the `erpnext.postings` view (RFC #494 § 6.3): one page of
 * the organization's postings in one filter, with each filter's count.
 *
 * Read through `composeErpnextReader`, which asks no plugin gate, so the
 * list stays readable while ERPNext is off (it is attached to the setup
 * page as a section, which the host lists then too); the host shows the
 * gate's notice and the retry disabled. The postings are read with the
 * person's own client under their staff read policy, filtered by the
 * organization. The labels (a tenant's name, a bill's invoice number and
 * issue date) are read for this page's postings only, through billing's
 * and community management's contracts (./labels.ts).
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { composeErpnextReader } from "../compose";
import { POSTINGS_PAGE_SIZE, buildPostingsModel } from "./postings-model";
import { parseCursor, parseShow } from "./postings-query";
import { readBillLabels, readTenantLabels } from "./labels";
import { ERPNEXT_PAGE_REFUSALS, erpnextLoadRefusal } from "./refusals";

export async function loadPostings(req: SurfaceRequest): Promise<Loaded<LoadedModel<"collection">>> {
  const show = parseShow(req.search.get("show"));
  const after = parseCursor(req.search.get("after"));
  const composed = await composeErpnextReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return erpnextLoadRefusal(composed);
  try {
    const [page, counts, setup] = await Promise.all([
      composed.data.erpnext.listPostings({ show, after, limit: POSTINGS_PAGE_SIZE }),
      composed.data.erpnext.countPostings(),
      composed.data.erpnext.readSetup(),
    ]);
    if (!page.ok) return erpnextLoadRefusal(page);
    if (!counts.ok) return erpnextLoadRefusal(counts);
    if (!setup.ok) return erpnextLoadRefusal(setup);

    let bills, tenants;
    try {
      bills = await readBillLabels(
        composed.data.contracts,
        page.data.postings.filter((p) => p.kind === "sales_invoice").map((p) => p.source_id)
      );
      tenants = await readTenantLabels(composed.data.contracts, [
        ...page.data.postings.filter((p) => p.kind === "customer").map((p) => p.source_id),
        ...[...bills.values()].map((b) => b.tenantId),
      ]);
    } catch {
      return ERPNEXT_PAGE_REFUSALS.unavailable;
    }
    return {
      ok: true,
      model: buildPostingsModel({
        organizationId: req.organizationId,
        show,
        page: page.data,
        counts: counts.data,
        setup: setup.data,
        tenants,
        bills,
        now: req.now,
        fmt: req.fmt,
      }),
    };
  } finally {
    await composed.data.dispose();
  }
}
