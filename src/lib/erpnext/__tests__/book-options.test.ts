/**
 * listBookOptions (../book-options.ts): the company's currency and the seven
 * lists' exact queries, in name order and one past the limit; an account in
 * another currency than the company's left out; a longer list cut to the
 * limit and marked incomplete; a row MGM does not read answered as a bad response;
 * the first failed call in a fixed order; and the lists' filters agreeing
 * with what checkMapping accepts.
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
      options: Object.fromEntries(BOOK_LISTS.map((name) => [name, { options: [], complete: true }])),
    });
    expect(list.mock.calls).toEqual([
      ["Company", { fields: ["name", "default_currency"], filters: { name: COMPANY }, limit: 2 }, { signal }],
      ["Account", { fields: ["name", "account_currency"], filters: { company: COMPANY, is_group: 0, disabled: 0, account_type: "Receivable" }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Account", { fields: ["name", "account_currency"], filters: { company: COMPANY, is_group: 0, disabled: 0, root_type: "Income" }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Account", { fields: ["name", "account_currency"], filters: { company: COMPANY, is_group: 0, disabled: 0, account_type: ["in", ["Tax", "Chargeable"]] }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Item", { fields: ["name", "item_name", "stock_uom"], filters: { disabled: 0, is_sales_item: 1, has_variants: 0, is_stock_item: 0 }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Cost Center", { fields: ["name"], filters: { company: COMPANY, is_group: 0, disabled: 0 }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Customer Group", { fields: ["name"], filters: { is_group: 0 }, limit: 501, orderBy: "name asc" }, { signal }],
      ["Territory", { fields: ["name"], filters: { is_group: 0 }, limit: 501, orderBy: "name asc" }, { signal }],
    ]);
  });

  it("hands out each record's name, an item's own name and unit, and an account's currency", async () => {
    const { client } = clientWith((doctype) =>
      doctype === "Item"
        ? [
            { name: "ELEC", item_name: "Electricity", stock_uom: "kWh" },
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
      { name: "ELEC-SERVICE" },
    ]);
    expect(result.options.receivableAccounts.options).toEqual([{ name: "Debtors - EE", currency: "UGX" }, { name: "Old - EE" }]);
    expect(result.options.territories).toEqual({ options: [{ name: "Territory One" }], complete: true });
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
    // Exactly the limit is all of them.
    expect(result.options.territories.complete).toBe(true);
  });

  it.each([
    ["a row with no name", { name: null }],
    ["a name over 140 characters", { name: "n".repeat(141) }],
    ["a currency that is not a code", { name: "A", account_currency: "Uganda shillings" }],
    ["a unit that is not text", { name: "A", stock_uom: 3 }],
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
      const row: Row = { name, company: COMPANY, account_currency: "UGX", root_type: "Asset", is_sales_item: 0 };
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
});
