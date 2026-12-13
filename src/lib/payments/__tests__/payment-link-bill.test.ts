import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { loadPaymentLinkBill } from "../payment-link-bill";

type Answer = { data: unknown; error: unknown };

/** A client answering each table's maybeSingle() from `answers`, recording the columns each read selects. */
function client(answers: Record<string, Answer>) {
  const selected: Record<string, string> = {};
  const supabase = {
    from(table: string) {
      return {
        select(columns: string) {
          selected[table] = columns;
          return {
            eq: () => ({ maybeSingle: async () => answers[table] ?? { data: null, error: null } }),
          };
        },
      };
    },
  } as unknown as SupabaseClient;
  return { supabase, selected };
}

const ID = "33333333-3333-4333-8333-333333333333";
const ROWS: Record<string, Answer> = {
  billing_line_items: { data: { total_amount: "4216800", billing_period_id: "p1" }, error: null },
  billing_periods: { data: { microgrid_id: "m1", start_date: "2026-10-01", end_date: "2026-10-31" }, error: null },
  microgrids: { data: { currency: "UGX" }, error: null },
};

describe("loadPaymentLinkBill", () => {
  it("answers the bill's amount, currency and period, as the checkout names them", async () => {
    const { supabase } = client(ROWS);
    expect(await loadPaymentLinkBill(supabase, ID)).toEqual({
      amount: 4216800,
      currency: "UGX",
      periodLabel: "2026-10-01 – 2026-10-31",
    });
  });

  it("reads no tenant, device, community or organization, and only the columns it shows", async () => {
    const { supabase, selected } = client(ROWS);
    await loadPaymentLinkBill(supabase, ID);
    expect(selected).toEqual({
      billing_line_items: "total_amount, billing_period_id",
      billing_periods: "microgrid_id, start_date, end_date",
      microgrids: "currency",
    });
  });

  it("charges in UGX when the microgrid stores no currency, as checkout does", async () => {
    const { supabase } = client({ ...ROWS, microgrids: { data: { currency: null }, error: null } });
    expect((await loadPaymentLinkBill(supabase, ID))?.currency).toBe("UGX");
  });

  it.each(["billing_line_items", "billing_periods", "microgrids"])("answers null when the %s row is missing", async (table) => {
    const { supabase } = client({ ...ROWS, [table]: { data: null, error: null } });
    expect(await loadPaymentLinkBill(supabase, ID)).toBeNull();
  });

  it.each(["billing_line_items", "billing_periods", "microgrids"])("throws when reading %s fails", async (table) => {
    const { supabase } = client({ ...ROWS, [table]: { data: null, error: { message: "down" } } });
    await expect(loadPaymentLinkBill(supabase, ID)).rejects.toThrow();
  });

  it("throws on a total that is not a number", async () => {
    const { supabase } = client({ ...ROWS, billing_line_items: { data: { total_amount: "x", billing_period_id: "p1" }, error: null } });
    await expect(loadPaymentLinkBill(supabase, ID)).rejects.toThrow(/not a number/);
  });
});
