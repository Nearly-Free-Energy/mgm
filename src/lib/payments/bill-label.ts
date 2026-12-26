/**
 * How a bill is named to the person paying it: its period, as the checkout
 * describes it to the provider ("Utility bill for <period>",
 * PaymentsCapability.billToDescription), and its currency. The payments
 * repository builds a checkout's BillSnapshot with these, and the payment
 * link's page (src/app/api/billing-line-items/[lineItemId]/pay/route.ts)
 * shows the same, so the page and the provider's checkout agree. Pure.
 */

/** A billing period's dates as one label, e.g. `2026-10-01 – 2026-10-31`. */
export function billPeriodLabel(startDate: string, endDate: string): string {
  return `${startDate} – ${endDate}`;
}

/** The currency a bill is charged in: its microgrid's, else UGX for a row that stores none. */
export function billCurrency(stored: string | null | undefined): string {
  return stored || "UGX";
}
