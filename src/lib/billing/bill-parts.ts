/**
 * bill-parts.ts — a bill's stored parts.
 *
 * A bill stores what its total is made of (migration 20261212110000): the
 * service charge, the net, the tax and the tax rate it was calculated with.
 * The lines and the service charge add up to the net, and the net and the
 * tax add up to the total, on every bill that has them. Every document that
 * shows a bill's net or tax (the PDF, the CSV export, a posting to an
 * organization's books) reads them from here, so they cannot disagree.
 *
 * A bill whose period is pinned to no tariff has no stored parts, and
 * `storedBillParts` answers null: its documents fall back to deriving net
 * and tax from the total, as every bill's did before.
 */

export type BillParts = {
  /** The service charge in the bill, in the currency's major unit. */
  serviceCharge: number;
  /** The tier lines plus the service charge. */
  net: number;
  /** The total less the net. */
  tax: number;
  /** The rate the bill was calculated with, as a percentage (18 for 18%). */
  taxRatePct: number;
};

export type BillPartColumns = {
  service_charge_amount?: number | string | null;
  net_amount?: number | string | null;
  tax_amount?: number | string | null;
  tax_rate?: number | string | null;
};

/** PostgREST returns NUMERIC as a number or, for large values, a string. */
function numeric(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The bill's stored parts, or null when it has none. */
export function storedBillParts(bill: BillPartColumns): BillParts | null {
  const serviceCharge = numeric(bill.service_charge_amount);
  const net = numeric(bill.net_amount);
  const tax = numeric(bill.tax_amount);
  const rate = numeric(bill.tax_rate);
  if (serviceCharge === null || net === null || tax === null || rate === null) return null;
  // A fraction times 100 carries float dust (0.18 * 100 = 18.000000000000004).
  return { serviceCharge, net, tax, taxRatePct: Math.round(rate * 100 * 1e6) / 1e6 };
}
