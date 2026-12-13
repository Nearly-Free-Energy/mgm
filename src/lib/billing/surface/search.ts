import "server-only";

/**
 * Billing's search (#415): "#" finds the organization's billing periods.
 *
 * A period has no name column: what a person sees is its name ("October
 * 2026", periodName in ../close.ts), its dates as the host labels them
 * (./period-label.ts) and its microgrid. So the newest SCAN_PERIODS periods
 * of the organization are read and matched here, case-insensitively, on
 * those three, and the query never reaches the database. An older period is
 * not found; if organizations come to hold more, match the microgrid's name
 * in the database instead.
 *
 * The read goes through the person's own client, so row-level security
 * limits it to the periods of microgrids the person can access (the
 * billing_periods policy, through user_can_access_microgrid; if that policy
 * stops limiting it, this read must check access itself), and is filtered
 * to the request's organization explicitly, since a super admin's row-level
 * security shows every organization. The embedded microgrid is read for its
 * name only (in MICROGRID_PUBLIC_COLUMNS, src/lib/types/microgrid-columns.ts;
 * if it leaves that projection, revisit). A read that fails throws a fixed
 * message, which names no record, so it is safe for the host to log; if the
 * host ever passes a search's error to the person, revisit what it says.
 */
import type { EntityHit } from "@/lib/gui/contract";
import type { SurfaceRequest } from "@/lib/gui/surface";
import { SEARCH_LIMIT, labelOf, nameContains, one, rowsOf, text } from "@/lib/search/contains";
import { periodName } from "../close";
import { periodLabel } from "./period-label";

/**
 * How many of the organization's newest periods are matched. One read holds
 * them only while PostgREST's max_rows is at least this: 1000 in
 * supabase/config.toml [api] locally, and the hosted project's own API
 * setting. If either is set below SCAN_PERIODS, lower SCAN_PERIODS with it,
 * or the oldest periods drop out of search silently.
 */
export const SCAN_PERIODS = 500;

export async function findBillingPeriods(req: SurfaceRequest, q: string): Promise<EntityHit[]> {
  const read = await req.supabase
    .from("billing_periods")
    .select("id, start_date, end_date, microgrid_id, microgrids!inner(name, communities!inner(org_id))")
    .eq("microgrids.communities.org_id", req.organizationId)
    .order("start_date", { ascending: false })
    .order("id", { ascending: true })
    .limit(SCAN_PERIODS);
  const hits: EntityHit[] = [];
  for (const r of rowsOf(read, "billing periods")) {
    const [id, start, end, microgridId] = [text(r.id), text(r.start_date), text(r.end_date), text(r.microgrid_id)];
    if (!id || !start || !end || !microgridId) continue;
    const dates = periodLabel(req.fmt, start, end);
    const name = periodName(start, end) ?? dates;
    const microgrid = text(one(r.microgrids)?.name);
    if (![name, dates, microgrid ?? ""].some((s) => nameContains(s, q))) continue;
    hits.push({ kind: "billingPeriod", id, label: labelOf(name, microgrid), href: `/microgrids/${microgridId}/billing/${id}` });
    if (hits.length === SEARCH_LIMIT) break;
  }
  return hits;
}
