import { describe, it, expect } from "vitest";
import { calculateTieredCost } from "../calculations";
import { addDays, toIssuedInvoice, DEFAULT_DUE_DAYS, type IssuedInvoiceSource } from "../issued-invoices";

const TIERS = [
  { label: "T1", min_kwh: 1, max_kwh: 15, rate_per_kwh: 250 },
  { label: "T2", min_kwh: 16, max_kwh: null, rate_per_kwh: 779.4 },
];

/** A bill as the application calculates and the database stores it. */
function source(usage: number, overrides: Partial<IssuedInvoiceSource> = {}): IssuedInvoiceSource {
  const calc = calculateTieredCost(usage, TIERS, 7320, 0.18);
  return {
    id: "bill-1",
    invoice_number: "EX-2026-00007",
    issue_date: "2026-12-03",
    tenant_id: "tenant-1",
    total_amount: calc.totalAmount,
    tier_breakdown: calc.tierBreakdown,
    service_charge_amount: calc.serviceCharge,
    net_amount: calc.netAmount,
    tax_amount: calc.taxAmount,
    tax_rate: 0.18,
    period: { id: "period-1", start_date: "2026-11-01", end_date: "2026-11-30" },
    microgrid: { id: "mg-1", currency: "UGX", community_id: "comm-1" },
    tariffTiers: TIERS,
    dueDays: 14,
    ...overrides,
  };
}

describe("toIssuedInvoice", () => {
  it("maps an issued bill: number, dates, places, lines with the tariff's rates, and parts", () => {
    const invoice = toIssuedInvoice(source(53.214));
    expect(invoice).toMatchObject({
      id: "bill-1",
      readiness: "ready",
      number: "EX-2026-00007",
      issueDate: "2026-12-03",
      dueDate: "2026-12-17",
      tenantId: "tenant-1",
      microgridId: "mg-1",
      communityId: "comm-1",
      period: { id: "period-1", startDate: "2026-11-01", endDate: "2026-11-30" },
      currency: "UGX",
      serviceCharge: 7320,
      taxRatePct: 18,
    });
    expect(invoice.lines).toEqual([
      { tier: 1, label: "T1", quantityKwh: 15, ratePerKwh: 250, amount: 3750 },
      { tier: 2, label: "T2", quantityKwh: 38.214, ratePerKwh: 779.4, amount: 29784 },
    ]);
    // The parts add up, on the invoice as on the bill.
    const lines = invoice.lines.reduce((sum, l) => sum + l.amount, 0);
    expect(invoice.net).toBe(lines + invoice.serviceCharge!);
    expect(invoice.net! + invoice.tax!).toBe(invoice.total);
  });

  it.each([0, 0.001, 9.5, 15, 15.001, 80, 187.006, 1234.567])(
    "every bill the application calculates is ready (%s kWh)",
    (usage) => {
      expect(toIssuedInvoice(source(usage)).readiness).toBe("ready");
    },
  );

  it("takes NUMERIC columns PostgREST returned as strings", () => {
    const base = source(20);
    const invoice = toIssuedInvoice({
      ...base,
      total_amount: String(base.total_amount),
      net_amount: String(base.net_amount),
      tax_amount: String(base.tax_amount),
      service_charge_amount: String(base.service_charge_amount),
      tax_rate: "0.18",
    });
    expect(invoice.readiness).toBe("ready");
    expect(invoice.total).toBe(Number(base.total_amount));
  });

  it.each([
    ["it has no number", { invoice_number: null }],
    ["it has no issue date", { issue_date: null }],
  ] as Array<[string, Partial<IssuedInvoiceSource>]>)("is not_issued when %s, and then has no due date only without an issue date", (_label, overrides) => {
    const invoice = toIssuedInvoice(source(20, overrides));
    expect(invoice.readiness).toBe("not_issued");
    expect(invoice.dueDate === null).toBe("issue_date" in overrides);
  });

  it("is no_parts when the bill stores none, and carries nulls for them", () => {
    const invoice = toIssuedInvoice(
      source(20, { service_charge_amount: null, net_amount: null, tax_amount: null, tax_rate: null, tariffTiers: null }),
    );
    expect(invoice).toMatchObject({ readiness: "no_parts", serviceCharge: null, net: null, tax: null, taxRatePct: null });
    expect(invoice.lines.every((l) => l.ratePerKwh === null)).toBe(true);
  });

  it("is parts_inconsistent when the stored tax is not the net times the rate", () => {
    const base = source(20);
    const invoice = toIssuedInvoice({
      ...base,
      total_amount: Number(base.total_amount) + 1,
      tax_amount: Number(base.tax_amount) + 1,
    });
    expect(invoice.readiness).toBe("parts_inconsistent");
  });

  it("not_issued is reported before the parts", () => {
    const invoice = toIssuedInvoice(source(20, { invoice_number: null, net_amount: null }));
    expect(invoice.readiness).toBe("not_issued");
  });

  it("uses the default days to pay and UGX when the community and microgrid name none", () => {
    const invoice = toIssuedInvoice(source(20, { dueDays: null, microgrid: { id: "mg-1", currency: null, community_id: "comm-1" } }));
    expect(invoice.dueDate).toBe(addDays("2026-12-03", DEFAULT_DUE_DAYS));
    expect(invoice.currency).toBe("UGX");
  });

  it("a line whose tier the tariff does not have, at its position and with its label, has no rate", () => {
    const invoice = toIssuedInvoice(source(20, { tariffTiers: [{ label: "T1", rate_per_kwh: 250 }] }));
    expect(invoice.lines.map((l) => l.ratePerKwh)).toEqual([250, null]);
    const renamed = toIssuedInvoice(source(20, { tariffTiers: [TIERS[0], { label: "T2 renamed", rate_per_kwh: 779.4 }] }));
    expect(renamed.lines.map((l) => l.ratePerKwh)).toEqual([250, null]);
  });

  it("numbers each line by its tier's position, and takes the rate of that tier even where labels repeat or are absent", () => {
    const same = [
      { label: "Energy", min_kwh: 1, max_kwh: 15, rate_per_kwh: 250 },
      { label: "Energy", min_kwh: 16, max_kwh: null, rate_per_kwh: 779.4 },
    ];
    const calc = calculateTieredCost(20, same, 7320, 0.18);
    const repeated = toIssuedInvoice(source(20, { tariffTiers: same, tier_breakdown: calc.tierBreakdown }));
    expect(repeated.lines.map((l) => [l.tier, l.label, l.ratePerKwh])).toEqual([
      [1, "Energy", 250],
      [2, "Energy", 779.4],
    ]);
    // A tier saved without a label (TierEditor sends one back as it was): its line has none either.
    const unlabelled = [
      { min_kwh: 1, max_kwh: 15, rate_per_kwh: 250 },
      { min_kwh: 16, max_kwh: null, rate_per_kwh: 779.4 },
    ];
    const bare = calculateTieredCost(20, unlabelled as typeof TIERS, 7320, 0.18);
    const absent = toIssuedInvoice(source(20, { tariffTiers: unlabelled as typeof TIERS, tier_breakdown: bare.tierBreakdown }));
    expect(absent.lines.map((l) => [l.tier, l.label, l.ratePerKwh])).toEqual([
      [1, "", 250],
      [2, "", 779.4],
    ]);
  });
});

describe("addDays", () => {
  it("crosses a month and a year as a calendar date", () => {
    expect(addDays("2026-12-28", 8)).toBe("2027-01-05");
    expect(addDays("2028-02-25", 8)).toBe("2028-03-04");
  });
});
