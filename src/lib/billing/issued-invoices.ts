/**
 * issued-invoices.ts — billing's contract for a system that records issued
 * invoices somewhere else (RFC #494 § 3.2).
 *
 * An issued invoice is a bill of a closed period, in a shape that names no
 * table and no accounting system: its number and dates, who it is for, its
 * lines, and the parts its total is made of. A plugin that posts invoices to
 * an organization's books reads this and nothing else of billing's, so
 * billing stays as it is for an organization with no such plugin, and a
 * second accounting system reads the same shape.
 *
 * Everything here comes from what the bill stores (migrations
 * 20261212100000, 20261212110000 and 20261212190000): a bill is issued when
 * its period is closed, stores its own net, tax and rate, and does not
 * change after that. So an invoice read twice is the same invoice, except
 * for its due date (see `dueDate`).
 *
 * A bill of a closed period is not always ready to be recorded. `readiness`
 * says why not, in a closed list, and a reader of this contract records only
 * a `ready` one:
 *   - `not_issued`: it has no issue date or no invoice number (its period
 *     was closed before bills were issued at close, or while its community
 *     had no invoice prefix, and nobody has downloaded it since);
 *   - `no_parts`: it stores no net and tax, because its period is pinned to
 *     no tariff;
 *   - `parts_inconsistent`: its stored tax is not its net times its rate,
 *     rounded as the calculation rounds, so its total was not made by the
 *     application's formula (a fixture or an imported total).
 *
 * This module is pure: it maps rows it is given. The reads are in
 * ./infrastructure/issued-invoice-reader.ts.
 */

import { roundAmount } from "./precision";
import { storedBillParts, type BillPartColumns } from "./bill-parts";

/**
 * One tier's line. A recorder posts the line's `amount` as it is and never
 * works it out again from the rate and the quantity: the amount is rounded
 * to the currency's unit, so `ratePerKwh` times `quantityKwh` does not always
 * equal it, and an invoice recomputed from its lines would not add up to the
 * bill's total. The rate and the quantity are there to be shown.
 */
export type IssuedInvoiceLine = {
  /**
   * The tier's position in the bill's tariff, 1 for the first. A bill's
   * tier breakdown is written in tier order from the first tier with no
   * gap (calculateTieredCost in ./calculations.ts), so its line i is tier
   * i + 1. A tier has no id and its label is optional and not unique, so a
   * recorder that keys anything by tier keys it by this (the ERPNext
   * mapping's tier items, RFC #494 § 7). If the breakdown ever skips a
   * tier or changes its order, this is no longer the tier's position.
   */
  tier: number;
  /** The tier's label, as the tariff names it; may be empty, since a tier's label is optional. */
  label: string;
  /** Energy in the line, in kWh. */
  quantityKwh: number;
  /**
   * The tariff's rate for the tier, per kWh: the rate of the tariff's tier
   * at the line's position, when that tier has the line's label (or both
   * have none); null otherwise, as when the tariff the period is pinned to
   * no longer has that tier there.
   */
  ratePerKwh: number | null;
  /** The line's amount, in the currency's major unit. */
  amount: number;
};

export type IssuedInvoiceReadiness = "ready" | "not_issued" | "no_parts" | "parts_inconsistent";

export type IssuedInvoice = {
  /** The bill's id: stable, and the key a recorder keeps its own record under. */
  id: string;
  readiness: IssuedInvoiceReadiness;
  /** `{prefix}-{YYYY}-{NNNNN}`; null while `not_issued`. */
  number: string | null;
  /** The day the bill was issued, `YYYY-MM-DD`; null while `not_issued`. */
  issueDate: string | null;
  /**
   * The issue date plus the community's days to pay; null while `not_issued`.
   * Unlike the rest of an invoice it is not stored: it follows the
   * community's current setting, so an invoice read again after a manager
   * changes that setting has another due date. A recorder that posts an
   * invoice once is unaffected. If a reader ever needs it fixed, store it
   * on the bill at issue, beside the issue date.
   */
  dueDate: string | null;
  tenantId: string;
  microgridId: string;
  communityId: string;
  period: { id: string; startDate: string; endDate: string };
  currency: string;
  lines: IssuedInvoiceLine[];
  /** Null with `no_parts`, as are the three below. */
  serviceCharge: number | null;
  net: number | null;
  tax: number | null;
  /** The rate the bill was calculated with, as a percentage (18 for 18%). */
  taxRatePct: number | null;
  total: number;
};

/** The days to pay when the community's invoice settings name none (render.tsx's default). */
export const DEFAULT_DUE_DAYS = 8;

/** One bill with what the mapper needs from its period, microgrid, community and tariff. */
export type IssuedInvoiceSource = BillPartColumns & {
  id: string;
  invoice_number: string | null;
  issue_date: string | null;
  tenant_id: string;
  total_amount: number | string;
  tier_breakdown: ReadonlyArray<{ label: string; kwh: number; amount: number }> | null;
  period: { id: string; start_date: string; end_date: string };
  microgrid: { id: string; currency: string | null; community_id: string };
  /** The tiers of the tariff the period is pinned to, or null when it is pinned to none. */
  tariffTiers: ReadonlyArray<{ label: string; rate_per_kwh: number }> | null;
  /** `invoice_config.payment.due_days_after_issue` of the community, when set. */
  dueDays: number | null;
};

/** `YYYY-MM-DD` plus a number of days, as a calendar date. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function toIssuedInvoice(source: IssuedInvoiceSource): IssuedInvoice {
  const parts = storedBillParts(source);
  const total = Number(source.total_amount);
  const tariffTiers = source.tariffTiers ?? [];
  const issued = source.issue_date !== null && source.invoice_number !== null;

  let readiness: IssuedInvoiceReadiness = "ready";
  if (!issued) readiness = "not_issued";
  else if (!parts) readiness = "no_parts";
  // The same expression calculateTieredCost uses (./calculations.ts), on the
  // stored fraction, so a bill it made always passes.
  else if (roundAmount(parts.net * Number(source.tax_rate)) !== parts.tax) readiness = "parts_inconsistent";

  return {
    id: source.id,
    readiness,
    number: source.invoice_number,
    issueDate: source.issue_date,
    dueDate: source.issue_date ? addDays(source.issue_date, source.dueDays ?? DEFAULT_DUE_DAYS) : null,
    tenantId: source.tenant_id,
    microgridId: source.microgrid.id,
    communityId: source.microgrid.community_id,
    period: { id: source.period.id, startDate: source.period.start_date, endDate: source.period.end_date },
    currency: source.microgrid.currency?.trim() || "UGX",
    // By position, not by label: two tiers may share a label, and a label
    // may be absent. The label must agree too, so a line read against a
    // tariff it was not calculated with has no rate rather than another's.
    lines: (source.tier_breakdown ?? []).map((line, i) => {
      const tier = tariffTiers[i];
      return {
        tier: i + 1,
        label: line.label ?? "",
        quantityKwh: line.kwh,
        ratePerKwh: tier && (tier.label ?? "") === (line.label ?? "") ? tier.rate_per_kwh : null,
        amount: line.amount,
      };
    }),
    serviceCharge: parts?.serviceCharge ?? null,
    net: parts?.net ?? null,
    tax: parts?.tax ?? null,
    taxRatePct: parts?.taxRatePct ?? null,
    total,
  };
}

/** What a recorder asks billing for. */
export type IssuedInvoiceQuery = {
  /**
   * Bills issued on or after this day, `YYYY-MM-DD` (the bill's
   * `issue_date`). A bill with no issue date is left out: it was never
   * issued, so it is no recorder's yet. The ERPNext job passes its
   * organization's cut-over date here (decisions of 14 December 2026 on
   * RFC #494, item 4: bills issued on or after it, no backfill); the
   * database checks the same day again when it takes the bill
   * (fn_erpnext_enqueue, migration 20261215100000).
   */
  issuedOnOrAfter: string;
  /** Page after this bill id; the list is in id order. */
  afterId?: string;
  /** At most this many, 1 to 500. */
  limit: number;
};

export interface IssuedInvoiceReader {
  /**
   * The organization's bills of closed periods, in id order, ready or not.
   * Fewer than `limit` means the end.
   */
  list(query: IssuedInvoiceQuery): Promise<IssuedInvoice[]>;
  /** The named bills, if they are the organization's and their period is closed. */
  get(ids: readonly string[]): Promise<IssuedInvoice[]>;
}
