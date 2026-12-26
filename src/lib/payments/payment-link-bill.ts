import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { billCurrency, billPeriodLabel } from "./bill-label";

/**
 * What a bill's payment link shows before checkout: the amount, its
 * currency and the bill's period, and nothing else. Whoever holds the link
 * sees it, signed in or not, so no tenant, unit, meter, address or
 * organization is read here; add a field only if anyone holding the link
 * may see it.
 */
export interface PaymentLinkBill {
  amount: number;
  currency: string;
  /** As the checkout names it to the provider (billPeriodLabel). */
  periodLabel: string;
}

/**
 * The bill a payment link names, read with the service-role client the
 * route passes in, or null when no bill has the id. Throws when a read
 * fails, so a database error is not answered as an unknown bill.
 *
 * It reads what the payments repository's loadBillSnapshot reads for the
 * same three figures (src/lib/payments/infrastructure/supabase-repository.ts),
 * so the page shows the total a checkout would charge; if the snapshot
 * starts taking its total or currency from elsewhere, change this with it.
 */
export async function loadPaymentLinkBill(
  supabase: SupabaseClient,
  lineItemId: string,
): Promise<PaymentLinkBill | null> {
  const { data: item, error: itemError } = await supabase
    .from("billing_line_items")
    .select("total_amount, billing_period_id")
    .eq("id", lineItemId)
    .maybeSingle<{ total_amount: number | string; billing_period_id: string }>();
  if (itemError) throw new Error("Could not load the bill");
  if (!item) return null;
  const { data: period, error: periodError } = await supabase
    .from("billing_periods")
    .select("microgrid_id, start_date, end_date")
    .eq("id", item.billing_period_id)
    .maybeSingle<{ microgrid_id: string; start_date: string; end_date: string }>();
  if (periodError) throw new Error("Could not load the bill's period");
  if (!period) return null;
  const { data: microgrid, error: microgridError } = await supabase
    .from("microgrids")
    .select("currency")
    .eq("id", period.microgrid_id)
    .maybeSingle<{ currency: string | null }>();
  if (microgridError) throw new Error("Could not load the bill's currency");
  if (!microgrid) return null;
  const amount = Number(item.total_amount);
  if (!Number.isFinite(amount)) throw new Error("The bill's total is not a number");
  return {
    amount,
    currency: billCurrency(microgrid.currency),
    periodLabel: billPeriodLabel(period.start_date, period.end_date),
  };
}
