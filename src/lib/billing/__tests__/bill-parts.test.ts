import { describe, it, expect } from "vitest";
import { storedBillParts } from "../bill-parts";

describe("storedBillParts", () => {
  it("reads the four stored parts, the rate as a percentage", () => {
    expect(
      storedBillParts({ service_charge_amount: 7320, net_amount: 48770, tax_amount: 8779, tax_rate: 0.18 }),
    ).toEqual({ serviceCharge: 7320, net: 48770, tax: 8779, taxRatePct: 18 });
  });

  it("takes NUMERIC values PostgREST returned as strings", () => {
    expect(
      storedBillParts({ service_charge_amount: "0", net_amount: "5000", tax_amount: "0", tax_rate: "0" }),
    ).toEqual({ serviceCharge: 0, net: 5000, tax: 0, taxRatePct: 0 });
  });

  it.each([0.07, 0.165, 0.18, 0.2])("carries no float dust for a rate of %s", (rate) => {
    const parts = storedBillParts({ service_charge_amount: 0, net_amount: 1, tax_amount: 0, tax_rate: rate });
    expect(String(parts?.taxRatePct)).toBe(String(Number((rate * 100).toFixed(6))));
  });

  it.each([
    ["none is stored", {}],
    ["all are null", { service_charge_amount: null, net_amount: null, tax_amount: null, tax_rate: null }],
    ["one is missing", { service_charge_amount: 0, net_amount: 5000, tax_amount: 0, tax_rate: null }],
  ])("answers null when %s", (_label, columns) => {
    expect(storedBillParts(columns)).toBeNull();
  });
});
