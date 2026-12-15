/**
 * listBookOptions (../book-options.ts): the company's currency and the seven
 * lists' exact queries, in name order and one past the limit; an account in
 * another currency than the company's left out; a longer list cut to the
 * limit and marked incomplete; a row MGM does not read answered as a bad response;
 * the first failed call in a fixed order; `energyItems`, the items sold in
 * kWh in units that take fractions, found with one read of their units
 * after the lists; and the lists agreeing with what checkMapping accepts.
 */
import { describe, expect, it, vi } from "vitest";
import { ErpnextError, type ErpnextErrorCode } from "../errors";
import { BOOK_LISTS, BOOK_OPTIONS_LIMIT, bookQueries, listBookOptions, type BookOptionsClient } from "../book-options";
import type { StoredMapping } from "../mapping";
import { checkMapping, type MappingCheckClient } from "../mapping-check";

const COMPANY = "Example Energy Ltd";

type Row = Record<string, unknown>;

function clientWith(answer: (doctype: string, query: { filters: Record<string, unknown> }) => Row[], fail: Record<string, ErpnextErrorCode> = {}) {
  const list = vi.fn(async (doctype: string, query: { filters: Record<string, unknown> }) => {
    const filters = query.filters;
    const key = doctype === "Account" ? `Account:${String(filters.account_type ?? filters.root_type)}` : doctype;
    if (fail[key]) throw new ErpnextError(fail[key]);
    return answer(doctype, query);
  });
  return { client: { list } as unknown as BookOptionsClient, list };
}

describe("listBookOptions", () => {
  it("asks for each list's records in name order, one past the limit, with the caller's signal", async () => {
    const { client, list } = clientWith(() => []);
    const signal = AbortSignal.timeout(10_000);
    const result = await listBookOptions(client, { company: COMPANY, signal });
    expect(result).toEqual({
      options: Object.fromEntries([...BOOK_LISTS, "energyItems", "wholeUnitItems"].map((name) => [name, { options: [], complete: true }])),
    });
    expect(list.mock.calls).toEqual([
      ["Company", { fields: ["name", "default_currency"], filters: { name: COMPANY }, limit: 2 }, { signal }],
      ["Account", { fields: ["name", "account_currency"], filters: { company: COMPANY, is_group: 0, disabled: 0, account_type: "Receivable" }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Account", { fields: ["name", "account_currency"], filters: { company: COMPANY, is_group: 0, disabled: 0, root_type: "Income" }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Account", { fields: ["name", "account_currency"], filters: { company: COMPANY, is_group: 0, disabled: 0, account_type: ["in", ["Tax", "Chargeable"]] }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Item", { fields: ["name", "item_name", "stock_uom", "sales_uom"], filters: { disabled: 0, is_sales_item: 1, has_variants: 0, is_stock_item: 0 }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Cost Center", { fields: ["name"], filters: { company: COMPANY, is_group: 0, disabled: 0 }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Customer Group", { fields: ["name"], filters: { is_group: 0 }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Territory", { fields: ["name"], filters: { is_group: 0 }, limit: 501, orderBy: "name asc" }, { signal }],
    ]);
  });

  it("hands out each record's name, an item's own name and the unit it is sold in, and an account's currency", async () => {
    const { client } = clientWith((doctype) =>
      doctype === "Item"
        ? [
            { name: "ELEC", item_name: "Electricity", stock_uom: "kWh" },
            { name: "ELEC-NIGHT", stock_uom: "Nos", sales_uom: "Kilowatt-Hour" },
            { name: "ELEC-PACK", stock_uom: "kWh", sales_uom: "Nos" },
            { name: "ELEC-SERVICE", item_name: "ELEC-SERVICE", stock_uom: null },
          ]
        : doctype === "Account"
          ? [{ name: "Debtors - EE", account_currency: "UGX" }, { name: "Old - EE", account_currency: "" }]
          : [{ name: `${doctype} One` }]
    );
    const result = await listBookOptions(client, { company: COMPANY });
    if (!("options" in result)) throw new Error("expected options");
    expect(result.options.items.options).toEqual([
      { name: "ELEC", label: "Electricity", uom: "kWh" },
      { name: "ELEC-NIGHT", uom: "Kilowatt-Hour" },
      { name: "ELEC-PACK", uom: "Nos" },
      { name: "ELEC-SERVICE" },
    ]);
    // The energy item and tier items, for quantity lines: only those sold in kWh.
    expect(result.options.energyItems).toEqual({
      options: [
        { name: "ELEC", label: "Electricity", uom: "kWh" },
        { name: "ELEC-NIGHT", uom: "Kilowatt-Hour" },
      ],
      complete: true,
    });
    expect(result.options.receivableAccounts.options).toEqual([{ name: "Debtors - EE", currency: "UGX" }, { name: "Old - EE" }]);
    expect(result.options.territories).toEqual({ options: [{ name: "Territory One" }], complete: true });
  });

  it("leaves out of energyItems an item whose unit or stock unit must be a whole number, reading only the kWh items' units", async () => {
    const { client, list } = clientWith((doctype, query) =>
      doctype === "Item"
        ? [
            { name: "ELEC", stock_uom: "kWh" },
            { name: "ELEC-NIGHT", stock_uom: "Nos", sales_uom: "Kilowatt-Hour" },
            { name: "ELEC-SERVICE", stock_uom: "Box" },
          ]
        : doctype === "UOM"
          ? [
              { name: "kWh", must_be_whole_number: 0 },
              { name: "Kilowatt-Hour", must_be_whole_number: 0 },
              { name: "Nos", must_be_whole_number: 1 },
            ].filter((row) => ((query.filters.name as [string, string[]])[1]).includes(row.name))
          : []
    );
    const signal = AbortSignal.timeout(10_000);
    const result = await listBookOptions(client, { company: COMPANY, signal });
    if (!("options" in result)) throw new Error("expected options");
    expect(result.options.energyItems.options.map((o) => o.name)).toEqual(["ELEC"]);
    // Named apart, so a page can say why it cannot be picked.
    expect(result.options.wholeUnitItems).toEqual({ options: [{ name: "ELEC-NIGHT", uom: "Kilowatt-Hour" }], complete: true });
    expect(result.options.items.options.map((o) => o.name)).toEqual(["ELEC", "ELEC-NIGHT", "ELEC-SERVICE"]);
    expect(list.mock.calls.at(-1)).toEqual([
      "UOM",
      { fields: ["name", "must_be_whole_number"], filters: { name: ["in", ["Kilowatt-Hour", "Nos", "kWh"]] }, limit: 3 },
      { signal },
    ]);
    const failed = clientWith((doctype) => (doctype === "Item" ? [{ name: "ELEC", stock_uom: "kWh" }] : []), { UOM: "erpnext_timeout" });
    expect(await listBookOptions(failed.client, { company: COMPANY })).toEqual({ error: { code: "erpnext_timeout" } });
  });

  it("leaves out an account in another currency than the company's, and keeps one with none of its own", async () => {
    const { client } = clientWith((doctype) =>
      doctype === "Company"
        ? [{ name: COMPANY.toUpperCase(), default_currency: "KES" }, { name: COMPANY, default_currency: "UGX" }]
        : doctype === "Account"
          ? [
              { name: "Debtors - EE", account_currency: "UGX" },
              { name: "Debtors USD - EE", account_currency: "USD" },
              { name: "Old - EE", account_currency: null },
            ]
          : []
    );
    const result = await listBookOptions(client, { company: COMPANY });
    if (!("options" in result)) throw new Error("expected options");
    for (const list of ["receivableAccounts", "incomeAccounts", "taxAccounts"] as const) {
      expect(result.options[list]).toEqual({ options: [{ name: "Debtors - EE", currency: "UGX" }, { name: "Old - EE" }], complete: true });
    }
  });

  it("leaves every account in when the books hold no company of exactly this name", async () => {
    const { client } = clientWith((doctype) =>
      doctype === "Account" ? [{ name: "Debtors USD - EE", account_currency: "USD" }] : []
    );
    const result = await listBookOptions(client, { company: COMPANY });
    if (!("options" in result)) throw new Error("expected options");
    expect(result.options.receivableAccounts.options).toEqual([{ name: "Debtors USD - EE", currency: "USD" }]);
  });

  it.each([
    ["a currency that is not a code", [{ name: COMPANY, default_currency: "Uganda shillings" }]],
    ["no currency", [{ name: COMPANY }]],
    ["the company twice", [{ name: COMPANY, default_currency: "UGX" }, { name: COMPANY, default_currency: "UGX" }]],
  ])("answers a company with %s as a bad response", async (_label, rows) => {
    const { client } = clientWith((doctype) => (doctype === "Company" ? rows : []));
    expect(await listBookOptions(client, { company: COMPANY })).toEqual({ error: { code: "erpnext_bad_response" } });
  });

  it("keeps the first 500 of a longer list and says it is incomplete", async () => {
    const rows = Array.from({ length: BOOK_OPTIONS_LIMIT + 1 }, (_, n) => ({ name: `CC ${String(n).padStart(4, "0")}` }));
    const { client } = clientWith((doctype) => (doctype === "Cost Center" ? rows : rows.slice(0, BOOK_OPTIONS_LIMIT)));
    const result = await listBookOptions(client, { company: COMPANY });
    if (!("options" in result)) throw new Error("expected options");
    expect(result.options.costCenters.options).toHaveLength(BOOK_OPTIONS_LIMIT);
    expect(result.options.costCenters.complete).toBe(false);
    // energyItems is complete exactly when items is.
    const items = clientWith((doctype) => (doctype === "Item" ? rows.map((r) => ({ ...r, stock_uom: "kWh" })) : []));
    const cut = await listBookOptions(items.client, { company: COMPANY });
    if (!("options" in cut)) throw new Error("expected options");
    expect(cut.options.energyItems.options).toHaveLength(BOOK_OPTIONS_LIMIT);
    expect(cut.options.energyItems.complete).toBe(false);
    // Exactly the limit is all of them.
    expect(result.options.territories.complete).toBe(true);
  });

  it.each([
    ["a row with no name", { name: null }],
    ["a name over 140 characters", { name: "n".repeat(141) }],
    ["a currency that is not a code", { name: "A", account_currency: "Uganda shillings" }],
    ["a unit that is not text", { name: "A", stock_uom: 3 }],
    ["a sales unit that is not text", { name: "A", sales_uom: ["kWh"] }],
  ])("answers %s as a bad response", async (_label, row) => {
    const { client } = clientWith(() => [row]);
    expect(await listBookOptions(client, { company: COMPANY })).toEqual({ error: { code: "erpnext_bad_response" } });
  });

  it("answers the first failed list in its fixed order, whichever came back first", async () => {
    const { client } = clientWith(() => [], { Territory: "erpnext_forbidden", "Account:Income": "erpnext_timeout" });
    expect(await listBookOptions(client, { company: COMPANY })).toEqual({ error: { code: "erpnext_timeout" } });
    const company = clientWith(() => [], { Territory: "erpnext_forbidden", Company: "erpnext_unreachable" });
    expect(await listBookOptions(company.client, { company: COMPANY })).toEqual({ error: { code: "erpnext_unreachable" } });
  });

  it("lists only what checkMapping accepts: a mapping of each list's records passes it", async () => {
    // A record of each kind that qualifies by bookQueries' filters, in the
    // shape the check reads; if a filter and the check's rule part, this fails.
    const queries = bookQueries(COMPANY);
    const asRecord = (filters: Record<string, unknown>, name: string): Row => {
      const row: Row = { name, company: COMPANY, account_currency: "UGX", root_type: "Asset", is_sales_item: 0, stock_uom: "kWh" };
      for (const [key, value] of Object.entries(filters)) row[key] = Array.isArray(value) ? value[1][0] : value;
      return row;
    };
    const rows: Record<string, Row[]> = {
      Company: [{ name: COMPANY, default_currency: "UGX" }],
      Account: [
        asRecord(queries.receivableAccounts.filters, "Debtors - EE"),
        asRecord(queries.incomeAccounts.filters, "Sales - EE"),
        asRecord(queries.taxAccounts.filters, "VAT - EE"),
      ],
      Item: [asRecord(queries.items.filters, "ELEC")],
      "Cost Center": [asRecord(queries.costCenters.filters, "Site - EE")],
      "Customer Group": [asRecord(queries.customerGroups.filters, "Electricity")],
      Territory: [asRecord(queries.territories.filters, "Uganda")],
      UOM: [{ name: "kWh", must_be_whole_number: 0 }],
    };
    const client = {
      list: async (doctype: string, query: { filters: { name: unknown } }) => {
        const wanted = Array.isArray(query.filters.name) ? (query.filters.name[1] as string[]) : [query.filters.name];
        return rows[doctype].filter((r) => wanted.includes(r.name as string));
      },
    } as unknown as MappingCheckClient;
    const mapping: StoredMapping = {
      version: 1,
      receivableAccount: "Debtors - EE",
      incomeAccount: "Sales - EE",
      taxAccount: "VAT - EE",
      energyItem: "ELEC",
      serviceChargeItem: "ELEC",
      lineShape: "quantity",
      customerGroup: "Electricity",
      territory: "Uganda",
      customerContact: false,
      costCenters: { "11111111-1111-4111-8111-111111111111": "Site - EE" },
      tierItems: { 1: "ELEC" },
    };
    expect(await checkMapping(client, { company: COMPANY, mapping })).toEqual({ findings: [], companyCurrency: "UGX" });
  });

  it("offers nothing checkMapping refuses: every record of every list passes for its field, in either tier line shape", async () => {
    // Books holding records that qualify and records that each fail one
    // rule, served to both modules by a client that filters as the books do.
    const account = (name: string, change: Row = {}): Row => ({
      name,
      company: COMPANY,
      is_group: 0,
      disabled: 0,
      root_type: "Asset",
      account_type: "",
      account_currency: "UGX",
      ...change,
    });
    const item = (name: string, change: Row = {}): Row => ({
      name,
      disabled: 0,
      is_sales_item: 1,
      has_variants: 0,
      is_stock_item: 0,
      stock_uom: "kWh",
      sales_uom: null,
      ...change,
    });
    const data: Record<string, Row[]> = {
      Company: [{ name: COMPANY, default_currency: "UGX" }],
      Account: [
        account("Debtors - EE", { account_type: "Receivable" }),
        account("Debtors USD - EE", { account_type: "Receivable", account_currency: "USD" }),
        account("Debtors Old - EE", { account_type: "Receivable", account_currency: null }),
        account("Debtors Other - EE", { account_type: "Receivable", company: "Other Ltd" }),
        account("Sales - EE", { root_type: "Income", account_type: "Income Account" }),
        account("Sales KES - EE", { root_type: "Income", account_currency: "KES" }),
        account("Sales Group - EE", { root_type: "Income", is_group: 1 }),
        account("VAT - EE", { root_type: "Liability", account_type: "Tax" }),
        account("Levy - EE", { root_type: "Liability", account_type: "Chargeable", account_currency: "" }),
        account("VAT USD - EE", { root_type: "Liability", account_type: "Tax", account_currency: "USD" }),
        account("VAT Off - EE", { root_type: "Liability", account_type: "Tax", disabled: 1 }),
      ],
      Item: [
        item("ELEC"),
        item("ELEC-NIGHT", { stock_uom: "Nos", sales_uom: "Kilowatt-Hour" }),
        item("ELEC-UNIT", { stock_uom: "Kilowatt-Hour" }),
        item("ELEC-PACK", { sales_uom: "Nos" }),
        item("SERVICE", { stock_uom: "Nos" }),
        item("METER", { is_stock_item: 1 }),
        item("ELEC-TEMPLATE", { has_variants: 1 }),
      ],
      "Cost Center": [
        { name: "Site - EE", company: COMPANY, is_group: 0, disabled: 0 },
        { name: "Sites - EE", company: COMPANY, is_group: 1, disabled: 0 },
      ],
      "Customer Group": [{ name: "Electricity", is_group: 0 }, { name: "All Customer Groups", is_group: 1 }],
      Territory: [{ name: "Uganda", is_group: 0 }, { name: "All Territories", is_group: 1 }],
      UOM: [
        { name: "kWh", must_be_whole_number: 0 },
        { name: "Kilowatt-Hour", must_be_whole_number: 0 },
        { name: "Nos", must_be_whole_number: 1 },
      ],
    };
    const matches = (row: Row, key: string, want: unknown): boolean => {
      if (Array.isArray(want) && want[0] === "in") return (want[1] as unknown[]).includes(row[key]);
      if (want === 0) return !row[key];
      return row[key] === want;
    };
    const client = {
      list: async (doctype: string, query: { filters: Record<string, unknown> }) =>
        data[doctype].filter((row) => Object.entries(query.filters).every(([key, want]) => matches(row, key, want))),
    } as unknown as BookOptionsClient & MappingCheckClient;

    const result = await listBookOptions(client, { company: COMPANY });
    if (!("options" in result)) throw new Error("expected options");
    const names = (list: keyof typeof result.options) => result.options[list].options.map((o) => o.name);
    // Each list holds what qualifies, so the check below is not vacuous.
    expect(names("receivableAccounts")).toEqual(["Debtors - EE", "Debtors Old - EE"]);
    expect(names("incomeAccounts")).toEqual(["Sales - EE"]);
    expect(names("taxAccounts")).toEqual(["VAT - EE", "Levy - EE"]);
    expect(names("items")).toEqual(["ELEC", "ELEC-NIGHT", "ELEC-UNIT", "ELEC-PACK", "SERVICE"]);
    // ELEC-NIGHT is sold in kWh but stocked in Nos, which must be whole.
    expect(names("energyItems")).toEqual(["ELEC", "ELEC-UNIT"]);

    const base: StoredMapping = {
      version: 1,
      receivableAccount: names("receivableAccounts")[0],
      incomeAccount: names("incomeAccounts")[0],
      taxAccount: names("taxAccounts")[0],
      energyItem: names("energyItems")[0],
      serviceChargeItem: names("items")[0],
      lineShape: "quantity",
      customerGroup: names("customerGroups")[0],
      territory: names("territories")[0],
      customerContact: false,
      costCenters: { "11111111-1111-4111-8111-111111111111": names("costCenters")[0] },
      tierItems: {},
    };
    const picks: StoredMapping[] = [
      ...names("receivableAccounts").map((receivableAccount) => ({ ...base, receivableAccount })),
      ...names("incomeAccounts").map((incomeAccount) => ({ ...base, incomeAccount })),
      ...names("taxAccounts").map((taxAccount) => ({ ...base, taxAccount })),
      ...names("items").map((serviceChargeItem) => ({ ...base, serviceChargeItem })),
      ...names("energyItems").map((energyItem) => ({ ...base, energyItem, tierItems: { 1: energyItem } })),
      // In amount, any item will do for the energy item and the tiers.
      ...names("items").map((energyItem) => ({ ...base, lineShape: "amount" as const, energyItem, tierItems: { 2: energyItem } })),
      ...names("costCenters").map((costCenter) => ({ ...base, costCenters: { "11111111-1111-4111-8111-111111111111": costCenter } })),
      ...names("customerGroups").map((customerGroup) => ({ ...base, customerGroup })),
      ...names("territories").map((territory) => ({ ...base, territory })),
    ];
    for (const mapping of picks) {
      expect(await checkMapping(client, { company: COMPANY, mapping })).toEqual({ findings: [], companyCurrency: "UGX" });
    }
  });
});
