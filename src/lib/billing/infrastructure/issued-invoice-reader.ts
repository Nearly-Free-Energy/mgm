/**
 * The reads behind billing's issued-invoice contract (../issued-invoices.ts,
 * RFC #494 § 3.2).
 *
 * The reader is bound to one organization and one client. It is made for a
 * scheduled job's scope, whose client is the job route's service client and
 * so reads past row-level security: every read here is therefore filtered to
 * the organization by id, walking communities, then their microgrids, then
 * those microgrids' closed periods, then those periods' bills. A bill of
 * another organization is never returned, whatever id is asked for. With a
 * person's own client the same filters hold and row-level security holds
 * beside them.
 *
 * A page names its periods in the bills query, so the request grows with the
 * number of closed periods on or after the day asked for: about twelve a
 * year for each microgrid. If an organization comes to hold thousands of
 * them past its cut-over, page the periods too.
 *
 * It selects named columns only, on `microgrids` in particular
 * (no-microgrid-star-select.test.ts).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { InvoiceConfigSchema } from "@/lib/invoices/config-schema";
import {
  toIssuedInvoice,
  type IssuedInvoice,
  type IssuedInvoiceQuery,
  type IssuedInvoiceReader,
  type IssuedInvoiceSource,
} from "../issued-invoices";

export const ISSUED_INVOICE_MAX_LIMIT = 500;

const BILL_COLUMNS =
  "id, invoice_number, issue_date, tenant_id, total_amount, tier_breakdown, service_charge_amount, net_amount, tax_amount, tax_rate, billing_period_id";

type MicrogridRow = { id: string; currency: string | null; community_id: string };
type PeriodRow = {
  id: string;
  start_date: string;
  end_date: string;
  microgrid_id: string;
  rate_schedules: { tiers: unknown } | { tiers: unknown }[] | null;
};
type BillRow = Omit<IssuedInvoiceSource, "period" | "microgrid" | "tariffTiers" | "dueDays"> & {
  billing_period_id: string;
};

/** The organization's microgrids and each community's days to pay. */
async function organizationPlaces(client: SupabaseClient, organizationId: string) {
  const communities = await client.from("communities").select("id, invoice_config").eq("org_id", organizationId);
  if (communities.error) throw new Error(`issued invoices: communities: ${communities.error.message}`);
  const dueDays = new Map<string, number | null>();
  for (const row of (communities.data ?? []) as { id: string; invoice_config: unknown }[]) {
    const parsed = InvoiceConfigSchema.safeParse(row.invoice_config ?? {});
    dueDays.set(row.id, parsed.success ? (parsed.data.payment?.due_days_after_issue ?? null) : null);
  }
  if (dueDays.size === 0) return { microgrids: new Map<string, MicrogridRow>(), dueDays };

  const microgrids = await client
    .from("microgrids")
    .select("id, currency, community_id")
    .in("community_id", [...dueDays.keys()]);
  if (microgrids.error) throw new Error(`issued invoices: microgrids: ${microgrids.error.message}`);
  return {
    microgrids: new Map(((microgrids.data ?? []) as MicrogridRow[]).map((m) => [m.id, m])),
    dueDays,
  };
}

function tiersOf(period: PeriodRow): IssuedInvoiceSource["tariffTiers"] {
  const schedule = Array.isArray(period.rate_schedules) ? period.rate_schedules[0] : period.rate_schedules;
  if (!schedule || !Array.isArray(schedule.tiers)) return null;
  return schedule.tiers as { label: string; rate_per_kwh: number }[];
}

export function createIssuedInvoiceReader(options: {
  client: SupabaseClient;
  organizationId: string;
}): IssuedInvoiceReader {
  const { client, organizationId } = options;

  async function closedPeriods(
    microgridIds: string[],
    filter: { endedOnOrAfter?: string; ids?: string[] },
  ): Promise<Map<string, PeriodRow>> {
    if (microgridIds.length === 0) return new Map();
    let query = client
      .from("billing_periods")
      .select("id, start_date, end_date, microgrid_id, rate_schedules(tiers)")
      .eq("status", "closed")
      .in("microgrid_id", microgridIds);
    if (filter.endedOnOrAfter) query = query.gte("end_date", filter.endedOnOrAfter);
    if (filter.ids) query = query.in("id", filter.ids);
    const { data, error } = await query;
    if (error) throw new Error(`issued invoices: periods: ${error.message}`);
    return new Map(((data ?? []) as unknown as PeriodRow[]).map((p) => [p.id, p]));
  }

  function assemble(
    bills: BillRow[],
    periods: Map<string, PeriodRow>,
    places: Awaited<ReturnType<typeof organizationPlaces>>,
  ): IssuedInvoice[] {
    const invoices: IssuedInvoice[] = [];
    for (const bill of bills) {
      const period = periods.get(bill.billing_period_id);
      const microgrid = period ? places.microgrids.get(period.microgrid_id) : undefined;
      if (!period || !microgrid) continue;
      invoices.push(
        toIssuedInvoice({
          ...bill,
          period: { id: period.id, start_date: period.start_date, end_date: period.end_date },
          microgrid,
          tariffTiers: tiersOf(period),
          dueDays: places.dueDays.get(microgrid.community_id) ?? null,
        }),
      );
    }
    return invoices;
  }

  return {
    async list(query: IssuedInvoiceQuery) {
      const limit = Math.max(1, Math.min(ISSUED_INVOICE_MAX_LIMIT, Math.trunc(query.limit)));
      const places = await organizationPlaces(client, organizationId);
      const periods = await closedPeriods([...places.microgrids.keys()], {
        endedOnOrAfter: query.periodEndedOnOrAfter,
      });
      if (periods.size === 0) return [];
      let bills = client
        .from("billing_line_items")
        .select(BILL_COLUMNS)
        .in("billing_period_id", [...periods.keys()])
        .order("id", { ascending: true })
        .limit(limit);
      if (query.afterId) bills = bills.gt("id", query.afterId);
      const { data, error } = await bills;
      if (error) throw new Error(`issued invoices: bills: ${error.message}`);
      return assemble((data ?? []) as unknown as BillRow[], periods, places);
    },

    async get(ids: readonly string[]) {
      if (ids.length === 0) return [];
      const { data, error } = await client
        .from("billing_line_items")
        .select(BILL_COLUMNS)
        .in("id", [...ids].slice(0, ISSUED_INVOICE_MAX_LIMIT))
        .order("id", { ascending: true });
      if (error) throw new Error(`issued invoices: bills: ${error.message}`);
      const bills = (data ?? []) as unknown as BillRow[];
      if (bills.length === 0) return [];
      const places = await organizationPlaces(client, organizationId);
      const periods = await closedPeriods([...places.microgrids.keys()], {
        ids: [...new Set(bills.map((b) => b.billing_period_id))],
      });
      return assemble(bills, periods, places);
    },
  };
}
