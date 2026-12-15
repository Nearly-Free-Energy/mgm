/**
 * The reads behind billing's issued-invoice contract (../issued-invoices.ts,
 * RFC #494 § 3.2).
 *
 * The reader is bound to one organization and one client. It is made for a
 * scheduled job's scope, whose client is the job route's service client and
 * so reads past row-level security: every read here is therefore filtered to
 * the organization by id. A bill of another organization is never returned,
 * whatever id is asked for. With a person's own client the same filter holds
 * and row-level security holds beside it.
 *
 * Each read is one query on `billing_line_items`, joined inward to its
 * period, the period's microgrid and the microgrid's community, with the
 * bill's issue date, the closed status and the organization as filters on
 * the bill and those joins. So the page limit applies to bills alone: no list of periods or
 * microgrids is read first, which the database API would cut off at its row
 * limit (`max_rows` in supabase/config.toml) without saying so, hiding every
 * bill of a period past the cut. If a filter here is ever moved to a
 * separate lookup, page that lookup to its end.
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

const SELECT = `
  id, invoice_number, issue_date, tenant_id, total_amount, tier_breakdown,
  service_charge_amount, net_amount, tax_amount, tax_rate,
  billing_periods!inner (
    id, start_date, end_date, status,
    rate_schedules ( tiers ),
    microgrids!inner (
      id, currency, community_id,
      communities!inner ( id, org_id, invoice_config )
    )
  )`;

/** PostgREST returns a to-one join as an object or a one-element array. */
function one<T>(value: T | T[] | null | undefined): T | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

type CommunityJoin = { id: string; org_id: string; invoice_config: unknown };
type MicrogridJoin = {
  id: string;
  currency: string | null;
  community_id: string;
  communities: CommunityJoin | CommunityJoin[] | null;
};
type PeriodJoin = {
  id: string;
  start_date: string;
  end_date: string;
  status: string;
  rate_schedules: { tiers: unknown } | { tiers: unknown }[] | null;
  microgrids: MicrogridJoin | MicrogridJoin[] | null;
};
type BillRow = Omit<IssuedInvoiceSource, "period" | "microgrid" | "tariffTiers" | "dueDays"> & {
  billing_periods: PeriodJoin | PeriodJoin[] | null;
};

function dueDaysOf(invoiceConfig: unknown): number | null {
  const parsed = InvoiceConfigSchema.safeParse(invoiceConfig ?? {});
  return parsed.success ? (parsed.data.payment?.due_days_after_issue ?? null) : null;
}

export function createIssuedInvoiceReader(options: {
  client: SupabaseClient;
  organizationId: string;
}): IssuedInvoiceReader {
  const { client, organizationId } = options;

  /** The organization's bills of closed periods, before any narrowing. */
  function scoped() {
    return client
      .from("billing_line_items")
      .select(SELECT)
      .eq("billing_periods.status", "closed")
      .eq("billing_periods.microgrids.communities.org_id", organizationId);
  }

  function assemble(rows: BillRow[]): IssuedInvoice[] {
    const invoices: IssuedInvoice[] = [];
    for (const row of rows) {
      const { billing_periods, ...bill } = row;
      const period = one(billing_periods);
      const microgrid = one(period?.microgrids);
      const community = one(microgrid?.communities);
      // The inner joins and their filters already hold these. They are
      // checked again so a row is never returned on the join's word alone,
      // and a row that fails is an error, not a row left out: a page that
      // came back short would read as the end of the list.
      if (!period || !microgrid || !community || period.status !== "closed" || community.org_id !== organizationId) {
        throw new Error(`issued invoices: bill ${bill.id} is outside the organization's closed periods`);
      }
      const schedule = one(period.rate_schedules);
      invoices.push(
        toIssuedInvoice({
          ...bill,
          period: { id: period.id, start_date: period.start_date, end_date: period.end_date },
          microgrid: { id: microgrid.id, currency: microgrid.currency, community_id: microgrid.community_id },
          tariffTiers:
            schedule && Array.isArray(schedule.tiers)
              ? (schedule.tiers as { label: string; rate_per_kwh: number }[])
              : null,
          dueDays: dueDaysOf(community.invoice_config),
        }),
      );
    }
    return invoices;
  }

  return {
    async list(query: IssuedInvoiceQuery) {
      const limit = Math.max(1, Math.min(ISSUED_INVOICE_MAX_LIMIT, Math.trunc(query.limit)));
      let bills = scoped()
        // A NULL issue date never passes `gte`, so a bill never issued is left out.
        .gte("issue_date", query.issuedOnOrAfter)
        .order("id", { ascending: true })
        .limit(limit);
      if (query.afterId) bills = bills.gt("id", query.afterId);
      const { data, error } = await bills;
      if (error) throw new Error(`issued invoices: ${error.message}`);
      return assemble((data ?? []) as unknown as BillRow[]);
    },

    async get(ids: readonly string[]) {
      if (ids.length === 0) return [];
      const { data, error } = await scoped()
        .in("id", [...ids].slice(0, ISSUED_INVOICE_MAX_LIMIT))
        .order("id", { ascending: true });
      if (error) throw new Error(`issued invoices: ${error.message}`);
      return assemble((data ?? []) as unknown as BillRow[]);
    },
  };
}
