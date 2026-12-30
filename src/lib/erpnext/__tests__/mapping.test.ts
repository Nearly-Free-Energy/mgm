import { describe, expect, it } from "vitest";
import type { IssuedInvoice } from "@/lib/billing/issued-invoices";
import type { CustomerAccount } from "@/lib/community-management/customer-accounts";
import {
  customerFields,
  customerUpdate,
  salesInvoiceFields,
  toErpnextMapping,
  totalsAgree,
  type ErpnextMapping,
  type StoredMapping,
} from "../mapping";
import { sourceId } from "../source-id";

const ORG = "11111111-1111-4111-8111-111111111111";
const BILL = "22222222-2222-4222-8222-222222222222";
const TENANT = "33333333-3333-4333-8333-333333333333";
const MICROGRID = "44444444-4444-4444-8444-444444444444";
const INVOICE_SOURCE = sourceId(ORG, "sales_invoice", BILL);
const CUSTOMER_SOURCE = sourceId(ORG, "customer", TENANT);

const stored: StoredMapping = {
  version: 3,
  receivableAccount: "Debtors - EE",
  incomeAccount: "Sales - EE",
  taxAccount: "VAT - EE",
  energyItem: "ELEC",
  serviceChargeItem: "ELEC-SERVICE",
  lineShape: "quantity",
  customerGroup: null,
  territory: null,
  customerContact: false,
  costCenters: { [MICROGRID]: "Site One - EE" },
  // The first tier, the lifeline, sold as an item of its own; the rest as the energy item.
  tierItems: { 1: "ELEC-T1" },
};

const mapping: ErpnextMapping = toErpnextMapping(stored, "Example Energy Ltd", "UGX");

// 15 kWh at 250 and 30.5 kWh at 779.4, a service charge of 3,000; 18% tax.
const invoice: IssuedInvoice = {
  id: BILL,
  readiness: "ready",
  number: "EX-2026-00007",
  issueDate: "2026-12-01",
  dueDate: "2026-12-09",
  tenantId: TENANT,
  microgridId: MICROGRID,
  communityId: "55555555-5555-4555-8555-555555555555",
  period: { id: "66666666-6666-4666-8666-666666666666", startDate: "2026-11-01", endDate: "2026-11-30" },
  currency: "UGX",
  lines: [
    { tier: 1, label: "First 15 kWh", quantityKwh: 15, ratePerKwh: 250, amount: 3750 },
    { tier: 2, label: "16 to 80 kWh", quantityKwh: 30.5, ratePerKwh: 779.4, amount: 23772 },
    { tier: 3, label: "81 to 150 kWh", quantityKwh: 0, ratePerKwh: 900, amount: 0 },
  ],
  serviceCharge: 3000,
  net: 30522,
  tax: 5494,
  taxRatePct: 18,
  total: 36016,
};

const input = { invoice, mapping, customer: "CUST-0001", source: INVOICE_SOURCE };

function fieldsOf(result: ReturnType<typeof salesInvoiceFields>): Record<string, unknown> {
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.fields;
}

describe("toErpnextMapping", () => {
  it("adds the connection's company, the books' currency and MGM's naming series to the stored mapping", () => {
    expect(mapping).toEqual({
      ...stored,
      company: "Example Energy Ltd",
      companyCurrency: "UGX",
      invoiceNamingSeries: "MGM-.YYYY.-",
    });
  });
});

describe("salesInvoiceFields", () => {
  it("maps a bill to a draft with the bill's dates, accounts and source id", () => {
    const fields = fieldsOf(salesInvoiceFields({ ...input, billUrl: "https://mgm.example.com/go/bill" }));
    expect(fields).toMatchObject({
      doctype: "Sales Invoice",
      naming_series: "MGM-.YYYY.-",
      customer: "CUST-0001",
      company: "Example Energy Ltd",
      currency: "UGX",
      set_posting_time: 1,
      posting_date: "2026-12-01",
      due_date: "2026-12-09",
      debit_to: "Debtors - EE",
      cost_center: "Site One - EE",
      update_stock: 0,
      disable_rounded_total: 1,
      mgm_source_id: INVOICE_SOURCE,
      mgm_invoice_number: "EX-2026-00007",
      remarks: "MGM invoice EX-2026-00007 for 2026-11-01 to 2026-11-30. https://mgm.example.com/go/bill",
    });
    expect(fields).not.toHaveProperty("docstatus");
  });

  it("writes a row per tier with usage, each tier's item by position or the energy item, the service charge, and the stored tax as an actual amount", () => {
    const fields = fieldsOf(salesInvoiceFields(input));
    expect(fields.items).toEqual([
      {
        item_code: "ELEC-T1",
        income_account: "Sales - EE",
        cost_center: "Site One - EE",
        description: "First 15 kWh",
        qty: 15,
        rate: 250,
      },
      {
        item_code: "ELEC",
        income_account: "Sales - EE",
        cost_center: "Site One - EE",
        description: "16 to 80 kWh",
        qty: 30.5,
        rate: 779.4,
      },
      { item_code: "ELEC-SERVICE", income_account: "Sales - EE", cost_center: "Site One - EE", qty: 1, rate: 3000 },
    ]);
    expect(fields.taxes).toEqual([
      {
        charge_type: "Actual",
        account_head: "VAT - EE",
        description: "VAT 18%",
        tax_amount: 5494,
        cost_center: "Site One - EE",
      },
    ]);
  });

  it("writes the tax row as Tax with no rate when the bill stores none", () => {
    const fields = fieldsOf(salesInvoiceFields({ ...input, invoice: { ...invoice, taxRatePct: null } }));
    expect(fields.taxes).toEqual([
      {
        charge_type: "Actual",
        account_head: "VAT - EE",
        description: "Tax",
        tax_amount: 5494,
        cost_center: "Site One - EE",
      },
    ]);
  });

  it("writes MGM's own amounts when the organization chose that line shape", () => {
    const fields = fieldsOf(salesInvoiceFields({ ...input, mapping: { ...mapping, lineShape: "amount" } }));
    const items = fields.items as Array<Record<string, unknown>>;
    expect(items.map((row) => [row.qty, row.rate])).toEqual([
      [1, 3750],
      [1, 23772],
      [1, 3000],
    ]);
    expect(items[1].description).toBe("16 to 80 kWh: 30.5 kWh at 779.4 per kWh");
    const sum = items.reduce((total, row) => total + Number(row.qty) * Number(row.rate), 0);
    expect(sum).toBe(invoice.net);
  });

  it("leaves out the tax row and the service charge row when the bill has none", () => {
    const fields = fieldsOf(
      salesInvoiceFields({ ...input, invoice: { ...invoice, tax: 0, taxRatePct: 0, serviceCharge: 0 } })
    );
    expect(fields.taxes).toEqual([]);
    expect(fields.items).toHaveLength(2);
  });

  it("keys a tier's item by its position, so a renamed or unlabelled tier keeps its item", () => {
    const renamed = {
      ...invoice,
      lines: [
        { ...invoice.lines[0], label: "" },
        { ...invoice.lines[1], label: "Standard" },
      ],
    };
    const items = fieldsOf(salesInvoiceFields({ ...input, invoice: renamed })).items as Array<Record<string, unknown>>;
    expect(items.map((row) => [row.item_code, row.description])).toEqual([
      ["ELEC-T1", "Tier 1"],
      ["ELEC", "Standard"],
      ["ELEC-SERVICE", undefined],
    ]);
    const amounts = fieldsOf(
      salesInvoiceFields({ ...input, invoice: renamed, mapping: { ...mapping, lineShape: "amount" } })
    ).items as Array<Record<string, unknown>>;
    expect(amounts[0].description).toBe("Tier 1: 15 kWh at 250 per kWh");
  });

  it("sends no unit, so each row takes its item's own", () => {
    const items = fieldsOf(salesInvoiceFields(input)).items as Array<Record<string, unknown>>;
    expect(items.every((row) => !("uom" in row))).toBe(true);
  });

  it("needs no tax account for a bill with no tax, nor a service charge item for a bill with none", () => {
    const bare = { ...mapping, taxAccount: null, serviceChargeItem: null };
    const fields = fieldsOf(
      salesInvoiceFields({ ...input, mapping: bare, invoice: { ...invoice, tax: 0, taxRatePct: 0, serviceCharge: 0 } })
    );
    expect(fields.taxes).toEqual([]);
    expect(fields.items).toHaveLength(2);
  });

  it.each([
    ["invoice_not_ready", { invoice: { ...invoice, readiness: "parts_inconsistent" as const } }],
    ["invoice_not_ready", { invoice: { ...invoice, number: null } }],
    ["invoice_not_ready", { invoice: { ...invoice, net: null } }],
    ["currency_mismatch", { invoice: { ...invoice, currency: "KES" } }],
    ["cost_center_unmapped", { mapping: { ...mapping, costCenters: {} } }],
    ["tax_account_unmapped", { mapping: { ...mapping, taxAccount: null } }],
    ["service_charge_item_unmapped", { mapping: { ...mapping, serviceChargeItem: null } }],
    [
      "invoice_empty",
      {
        invoice: {
          ...invoice,
          lines: [{ tier: 1, label: "First 15 kWh", quantityKwh: 0, ratePerKwh: 250, amount: 0 }],
          net: 0,
          tax: 0,
          taxRatePct: 0,
          serviceCharge: 0,
          total: 0,
        },
      },
    ],
    [
      "tier_rate_unknown",
      { invoice: { ...invoice, lines: [{ tier: 1, label: "First 15 kWh", quantityKwh: 15, ratePerKwh: null, amount: 3750 }] } },
    ],
  ])("refuses with %s", (code, change) => {
    expect(salesInvoiceFields({ ...input, ...change })).toEqual({ ok: false, code });
  });

  it("writes no row for a tier with no usage", () => {
    const items = fieldsOf(salesInvoiceFields(input)).items as Array<Record<string, unknown>>;
    expect(items.map((row) => row.description)).not.toContain("81 to 150 kWh");
  });
});

describe("totalsAgree", () => {
  const draft = {
    name: "MGM-2026-0001",
    mgm_source_id: INVOICE_SOURCE,
    currency: "UGX",
    net_total: 30522,
    total_taxes_and_charges: 5494.0,
    grand_total: "36016.00",
  };

  it("passes a draft the books made into the same bill", () => {
    expect(totalsAgree(invoice, draft, INVOICE_SOURCE)).toBe(true);
    expect(totalsAgree(invoice, { ...draft, net_total: 30522.0000001 }, INVOICE_SOURCE)).toBe(true);
  });

  it.each([
    ["net", { net_total: 30521.7 }],
    ["tax", { total_taxes_and_charges: 5493.96 }],
    ["total", { grand_total: 36017 }],
    ["a missing total", { grand_total: undefined }],
    ["an empty total", { grand_total: "" }],
    ["currency", { currency: "KES" }],
    ["source id", { mgm_source_id: CUSTOMER_SOURCE }],
  ])("fails a draft that differs in %s", (_what, change) => {
    expect(totalsAgree(invoice, { ...draft, ...change }, INVOICE_SOURCE)).toBe(false);
  });

  it("fails a bill that stores no parts", () => {
    expect(totalsAgree({ ...invoice, net: null, tax: null }, draft, INVOICE_SOURCE)).toBe(false);
  });
});

describe("customers", () => {
  const account: CustomerAccount = {
    tenantId: TENANT,
    microgridId: MICROGRID,
    name: "Kato Holdings",
    customerType: "commercial",
    taxId: "1000123456",
  };

  it("gives the books a name, a kind, a tax number and the source id, and nothing else", () => {
    expect(customerFields(account, mapping, CUSTOMER_SOURCE)).toEqual({
      doctype: "Customer",
      customer_name: "Kato Holdings",
      customer_type: "Company",
      tax_id: "1000123456",
      mgm_source_id: CUSTOMER_SOURCE,
    });
  });

  it("adds contact details only when the mapping turns them on and the account carries them, and the mapped group and territory", () => {
    const withContact = { ...account, customerType: "residential" as const, taxId: null, contact: { email: "k@example.com", phone: null } };
    expect(customerFields(withContact, mapping, CUSTOMER_SOURCE)).not.toHaveProperty("email_id");
    const fields = customerFields(
      withContact,
      { ...mapping, customerGroup: "Electricity", territory: "Uganda", customerContact: true },
      CUSTOMER_SOURCE
    );
    expect(fields).toEqual({
      doctype: "Customer",
      customer_name: "Kato Holdings",
      customer_type: "Individual",
      customer_group: "Electricity",
      territory: "Uganda",
      email_id: "k@example.com",
      mgm_source_id: CUSTOMER_SOURCE,
    });
  });

  it("changes only a customer MGM created for this tenant", () => {
    const mine = { name: "CUST-1", mgm_source_id: CUSTOMER_SOURCE, customer_name: "Kato", customer_type: "Company" };
    expect(customerUpdate(mine, account, CUSTOMER_SOURCE)).toEqual({
      customer_name: "Kato Holdings",
      tax_id: "1000123456",
    });
    // One staff linked the tenant to: it carries no source id, or another's.
    expect(customerUpdate({ ...mine, mgm_source_id: null }, account, CUSTOMER_SOURCE)).toBeNull();
    expect(customerUpdate({ name: "CUST-2", customer_name: "Kato" }, account, CUSTOMER_SOURCE)).toBeNull();
    expect(
      customerUpdate({ ...mine, mgm_source_id: sourceId(ORG, "customer", BILL) }, account, CUSTOMER_SOURCE)
    ).toBeNull();
  });

  it("changes nothing when the books already agree", () => {
    const same = {
      name: "CUST-1",
      mgm_source_id: CUSTOMER_SOURCE,
      customer_name: "Kato Holdings",
      customer_type: "Company",
      tax_id: "1000123456",
    };
    expect(customerUpdate(same, account, CUSTOMER_SOURCE)).toBeNull();
    expect(customerUpdate({ ...same, tax_id: null }, { ...account, taxId: null }, CUSTOMER_SOURCE)).toBeNull();
  });
});
