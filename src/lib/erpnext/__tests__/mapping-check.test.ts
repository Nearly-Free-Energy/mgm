/**
 * checkMapping (../mapping-check.ts): one read per doctype with names to
 * check, filtered to exactly those names; each entry judged by its first
 * problem; findings in field order, then by microgrid or tier; names
 * compared exactly; a failed call answered as its code, the same whichever
 * call came back first; and nothing the books said leaves it but the
 * company's currency. With quantity tier lines, the units the energy and
 * tier items are sold and stocked in are read after the items, and one that
 * must be a whole number is a finding.
 */
import { describe, expect, it, vi } from "vitest";
import { ErpnextError, type ErpnextErrorCode } from "../errors";
import type { StoredMapping } from "../mapping";
import { checkMapping, type MappingCheckClient } from "../mapping-check";

const COMPANY = "Example Energy Ltd";
const MG_A = "11111111-1111-4111-8111-111111111111";
const MG_B = "22222222-2222-4222-8222-222222222222";
const SECRET_TEXT = "Kato Holdings owes 4,216,800";

const MAPPING: StoredMapping = {
  version: 1,
  receivableAccount: "Debtors - EE",
  incomeAccount: "Sales - EE",
  taxAccount: "VAT - EE",
  energyItem: "ELEC",
  serviceChargeItem: "ELEC-SERVICE",
  lineShape: "quantity",
  customerGroup: "Electricity",
  territory: "Uganda",
  customerContact: false,
  // The same cost centre twice, and the energy item again as a tier's: each name is read once.
  costCenters: { [MG_B]: "Site Two - EE", [MG_A]: "Site One - EE" },
  tierItems: { 3: "ELEC-T3", 1: "ELEC" },
};

type Row = Record<string, unknown>;

/** The books as fixtures: every record of each doctype. */
function books(overrides: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> {
  return {
    Company: [{ name: COMPANY, default_currency: "UGX" }],
    Account: [
      { name: "Debtors - EE", company: COMPANY, is_group: 0, disabled: 0, root_type: "Asset", account_type: "Receivable", account_currency: "UGX" },
      { name: "Sales - EE", company: COMPANY, is_group: 0, disabled: 0, root_type: "Income", account_type: "Income Account", account_currency: "UGX" },
      { name: "VAT - EE", company: COMPANY, is_group: 0, disabled: 0, root_type: "Liability", account_type: "Tax", account_currency: "" },
    ],
    Item: [
      { name: "ELEC", disabled: 0, is_sales_item: 1, has_variants: 0, is_stock_item: 0, stock_uom: "kWh", sales_uom: null },
      // A service charge is one line of quantity 1: its unit is not asked.
      { name: "ELEC-SERVICE", disabled: 0, is_sales_item: 1, has_variants: 0, is_stock_item: 0, stock_uom: "Nos" },
      { name: "ELEC-T3", disabled: 0, is_sales_item: 1, has_variants: 0, is_stock_item: 0, stock_uom: "Kilowatt-Hour", sales_uom: "Kilowatt-Hour" },
    ],
    // As ERPNext ships them: Nos must be whole, the kWh units need not.
    UOM: [
      { name: "kWh", must_be_whole_number: 0 },
      { name: "Kilowatt-Hour", must_be_whole_number: 0 },
      { name: "Nos", must_be_whole_number: 1 },
    ],
    "Cost Center": [
      { name: "Site One - EE", company: COMPANY, is_group: 0, disabled: 0 },
      { name: "Site Two - EE", company: COMPANY, is_group: 0, disabled: 0 },
    ],
    "Customer Group": [{ name: "Electricity", is_group: 0 }],
    Territory: [{ name: "Uganda", is_group: 0 }],
    ...overrides,
  };
}

/**
 * A client over the fixtures that filters as the books' database would:
 * by name, ignoring case. A doctype in `fail` throws its code; one in `raw`
 * answers its rows as they are, unfiltered.
 */
function clientOver(data: Record<string, Row[]>, fail: Record<string, ErpnextErrorCode | Error> = {}, raw: string[] = []) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const list = vi.fn(async (doctype: string, query: { filters: Record<string, unknown>; limit: number }, _options?: unknown) => {
    const failure = fail[doctype];
    if (failure) throw typeof failure === "string" ? new ErpnextError(failure) : failure;
    if (raw.includes(doctype)) return data[doctype] ?? [];
    const filter = query.filters.name;
    const wanted = Array.isArray(filter) ? (filter[1] as string[]) : [filter as string];
    const lower = new Set(wanted.map((n) => n.toLowerCase()));
    return (data[doctype] ?? []).filter((row) => lower.has(String(row.name).toLowerCase())).slice(0, query.limit);
  });
  return { client: { list } as unknown as MappingCheckClient, list };
}

describe("checkMapping", () => {
  it("passes a mapping the books hold and can use, and answers the company's currency", async () => {
    const { client } = clientOver(books());
    expect(await checkMapping(client, { company: COMPANY, mapping: MAPPING })).toEqual({ findings: [], companyCurrency: "UGX" });
  });

  it("reads each doctype once, filtered to exactly its names, each name once, with the caller's signal", async () => {
    const { client, list } = clientOver(books());
    const signal = AbortSignal.timeout(10_000);
    await checkMapping(client, { company: COMPANY, mapping: MAPPING, signal });
    const calls = Object.fromEntries(list.mock.calls.map(([doctype, query, options]) => [doctype, { query, options }]));
    expect(Object.keys(calls).sort()).toEqual(["Account", "Company", "Cost Center", "Customer Group", "Item", "Territory", "UOM"]);
    expect(calls.Company.query).toEqual({ fields: ["name", "default_currency"], filters: { name: COMPANY }, limit: 2 });
    expect(calls.Account.query).toEqual({
      fields: ["name", "company", "is_group", "disabled", "root_type", "account_type", "account_currency"],
      filters: { name: ["in", ["Debtors - EE", "Sales - EE", "VAT - EE"]] },
      limit: 3,
    });
    expect(calls.Item.query).toEqual({
      fields: ["name", "disabled", "is_sales_item", "has_variants", "is_stock_item", "stock_uom", "sales_uom"],
      filters: { name: ["in", ["ELEC", "ELEC-SERVICE", "ELEC-T3"]] },
      limit: 3,
    });
    expect(calls["Cost Center"].query).toEqual({
      fields: ["name", "company", "is_group", "disabled"],
      filters: { name: ["in", ["Site One - EE", "Site Two - EE"]] },
      limit: 2,
    });
    expect(calls["Customer Group"].query).toEqual({ fields: ["name", "is_group"], filters: { name: ["in", ["Electricity"]] }, limit: 1 });
    expect(calls.Territory.query).toEqual({ fields: ["name", "is_group"], filters: { name: ["in", ["Uganda"]] }, limit: 1 });
    // The units of the energy and tier items only, after the items: the service charge's Nos is not asked.
    expect(calls.UOM.query).toEqual({ fields: ["name", "must_be_whole_number"], filters: { name: ["in", ["Kilowatt-Hour", "kWh"]] }, limit: 2 });
    expect(list.mock.calls.at(-1)?.[0]).toBe("UOM");
    for (const { options } of Object.values(calls)) expect(options).toEqual({ signal });
  });

  it("makes no call for a doctype it has no name of", async () => {
    const { client, list } = clientOver(books());
    const bare: StoredMapping = {
      ...MAPPING,
      serviceChargeItem: null,
      customerGroup: null,
      territory: null,
      costCenters: {},
      tierItems: {},
    };
    expect(await checkMapping(client, { company: COMPANY, mapping: bare })).toEqual({ findings: [], companyCurrency: "UGX" });
    expect(list.mock.calls.map(([doctype]) => doctype).sort()).toEqual(["Account", "Company", "Item", "UOM"]);
  });

  it("finds every entry the books do not hold, in field order, then by microgrid and tier", async () => {
    const { client } = clientOver(
      books({ Company: [], Account: [], Item: [], "Cost Center": [], "Customer Group": [], Territory: [] })
    );
    expect(await checkMapping(client, { company: COMPANY, mapping: MAPPING })).toEqual({
      companyCurrency: null,
      findings: [
        { field: "company", problem: "missing" },
        { field: "receivable_account", problem: "missing" },
        { field: "income_account", problem: "missing" },
        { field: "tax_account", problem: "missing" },
        { field: "energy_item", problem: "missing" },
        { field: "service_charge_item", problem: "missing" },
        { field: "tier_item", problem: "missing", tier: 1 },
        { field: "tier_item", problem: "missing", tier: 3 },
        { field: "cost_center", problem: "missing", microgridId: MG_A },
        { field: "cost_center", problem: "missing", microgridId: MG_B },
        { field: "customer_group", problem: "missing" },
        { field: "territory", problem: "missing" },
      ],
    });
  });

  it("compares names exactly, so an entry whose capitals differ is missing", async () => {
    const data = books();
    data.Account[0] = { ...data.Account[0], name: "debtors - ee" };
    data.Company = [{ name: COMPANY.toUpperCase(), default_currency: "UGX" }];
    const { client } = clientOver(data);
    const result = await checkMapping(client, { company: COMPANY, mapping: MAPPING });
    expect(result.findings).toEqual([
      { field: "company", problem: "missing" },
      { field: "receivable_account", problem: "missing" },
    ]);
    expect(result.companyCurrency).toBeNull();
  });

  const account = (n: number, change: Row) => {
    const data = books();
    data.Account[n] = { ...data.Account[n], ...change };
    return data;
  };
  it.each([
    ["a receivable account of another company", account(0, { company: "Other Ltd" }), "receivable_account", "wrong_company"],
    ["a receivable account that is a group", account(0, { is_group: 1 }), "receivable_account", "is_group"],
    ["a disabled receivable account", account(0, { disabled: true }), "receivable_account", "disabled"],
    ["a receivable account of another type", account(0, { account_type: "Bank" }), "receivable_account", "wrong_type"],
    ["a receivable account in another currency", account(0, { account_currency: "USD" }), "receivable_account", "wrong_currency"],
    ["an income account not of root type Income", account(1, { root_type: "Expense" }), "income_account", "wrong_type"],
    ["an income account in another currency", account(1, { account_currency: "KES" }), "income_account", "wrong_currency"],
    ["a tax account of another type", account(2, { account_type: "Payable" }), "tax_account", "wrong_type"],
    ["a group that is also of another company: the first problem only", account(0, { company: "Other Ltd", is_group: 1 }), "receivable_account", "wrong_company"],
  ])("finds %s", async (_label, data, field, problem) => {
    const { client } = clientOver(data);
    expect((await checkMapping(client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([{ field, problem }]);
  });

  it("takes a Chargeable account for tax, and an account with no currency as the company's", async () => {
    const { client } = clientOver(account(2, { account_type: "Chargeable", account_currency: null }));
    expect((await checkMapping(client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([]);
  });

  const item = (n: number, change: Row) => {
    const data = books();
    data.Item[n] = { ...data.Item[n], ...change };
    return data;
  };
  it.each([
    ["a disabled energy item", item(0, { disabled: 1 }), [{ field: "energy_item", problem: "disabled" }, { field: "tier_item", problem: "disabled", tier: 1 }]],
    ["a service charge item that is not sold", item(1, { is_sales_item: 0 }), [{ field: "service_charge_item", problem: "wrong_type" }]],
    ["a tier item that is a template of variants", item(2, { has_variants: 1 }), [{ field: "tier_item", problem: "wrong_type", tier: 3 }]],
    ["a tier item kept in stock", item(2, { is_stock_item: 1 }), [{ field: "tier_item", problem: "wrong_type", tier: 3 }]],
    ["an energy item not sold in kWh", item(0, { stock_uom: "Nos" }), [{ field: "energy_item", problem: "wrong_unit" }, { field: "tier_item", problem: "wrong_unit", tier: 1 }]],
    ["an energy item with no unit", item(0, { stock_uom: null }), [{ field: "energy_item", problem: "wrong_unit" }, { field: "tier_item", problem: "wrong_unit", tier: 1 }]],
    ["a tier item whose sales unit is not kWh, whatever its stock unit", item(2, { stock_uom: "kWh", sales_uom: "Nos" }), [{ field: "tier_item", problem: "wrong_unit", tier: 3 }]],
    ["a tier item not sold and not in kWh: the first problem only", item(2, { is_sales_item: 0, sales_uom: "Nos" }), [{ field: "tier_item", problem: "wrong_type", tier: 3 }]],
  ])("finds %s", async (_label, data, findings) => {
    const { client } = clientOver(data);
    expect((await checkMapping(client, { company: COMPANY, mapping: MAPPING })).findings).toEqual(findings);
  });

  it("takes kWh in any capitals, and asks no unit of any item when tier lines are amounts", async () => {
    const upper = item(0, { stock_uom: "KWH" });
    expect((await checkMapping(clientOver(upper).client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([]);
    const nos = books();
    nos.Item = nos.Item.map((row) => ({ ...row, stock_uom: "Nos", sales_uom: null }));
    const amounts: StoredMapping = { ...MAPPING, lineShape: "amount" };
    expect((await checkMapping(clientOver(nos).client, { company: COMPANY, mapping: amounts })).findings).toEqual([]);
    expect((await checkMapping(clientOver(nos).client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([
      { field: "energy_item", problem: "wrong_unit" },
      { field: "tier_item", problem: "wrong_unit", tier: 1 },
      { field: "tier_item", problem: "wrong_unit", tier: 3 },
    ]);
  });

  it("finds an energy or tier item whose unit, or whose stock unit, must be a whole number", async () => {
    const wholeKwh = books();
    wholeKwh.UOM[0] = { name: "kWh", must_be_whole_number: 1 };
    expect((await checkMapping(clientOver(wholeKwh).client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([
      { field: "energy_item", problem: "whole_unit" },
      { field: "tier_item", problem: "whole_unit", tier: 1 },
    ]);
    // Sold in kWh, but stocked in Nos: the books check the stock quantity too.
    const stockedInNos = item(2, { stock_uom: "Nos" });
    expect((await checkMapping(clientOver(stockedInNos).client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([
      { field: "tier_item", problem: "whole_unit", tier: 3 },
    ]);
    // A unit the books do not hold is not one that must be whole.
    const noUnits = books({ UOM: [] });
    expect((await checkMapping(clientOver(noUnits).client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([]);
  });

  it("asks no unit's rule when tier lines are amounts, and none of a unit not in kWh", async () => {
    const wholeKwh = books();
    wholeKwh.UOM[0] = { name: "kWh", must_be_whole_number: 1 };
    const amounts = clientOver(wholeKwh);
    expect((await checkMapping(amounts.client, { company: COMPANY, mapping: { ...MAPPING, lineShape: "amount" } })).findings).toEqual([]);
    expect(amounts.list.mock.calls.map(([doctype]) => doctype)).not.toContain("UOM");
    // Not in kWh is the first problem, whatever the unit's rule.
    const nos = item(0, { stock_uom: "Nos" });
    expect((await checkMapping(clientOver(nos).client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([
      { field: "energy_item", problem: "wrong_unit" },
      { field: "tier_item", problem: "wrong_unit", tier: 1 },
    ]);
  });

  it("answers a failed read of the units as its code, after any failure of the first reads", async () => {
    expect(await checkMapping(clientOver(books(), { UOM: "erpnext_timeout" }).client, { company: COMPANY, mapping: MAPPING })).toEqual({
      findings: [],
      companyCurrency: null,
      error: { code: "erpnext_timeout" },
    });
    const both = clientOver(books(), { UOM: "erpnext_timeout", Territory: "erpnext_forbidden" });
    expect((await checkMapping(both.client, { company: COMPANY, mapping: MAPPING })).error).toEqual({ code: "erpnext_forbidden" });
  });

  it("finds a cost centre of another company, a group or a disabled one, for each microgrid it is mapped to", async () => {
    const data = books();
    data["Cost Center"] = [
      { name: "Site One - EE", company: COMPANY, is_group: 1, disabled: 0 },
      { name: "Site Two - EE", company: "Other Ltd", is_group: 0, disabled: 1 },
    ];
    const { client } = clientOver(data);
    expect((await checkMapping(client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([
      { field: "cost_center", problem: "is_group", microgridId: MG_A },
      { field: "cost_center", problem: "wrong_company", microgridId: MG_B },
    ]);
    const disabled = books();
    disabled["Cost Center"][0] = { ...disabled["Cost Center"][0], disabled: 1 };
    const shared = { ...MAPPING, costCenters: { [MG_A]: "Site One - EE", [MG_B]: "Site One - EE" } };
    expect((await checkMapping(clientOver(disabled).client, { company: COMPANY, mapping: shared })).findings).toEqual([
      { field: "cost_center", problem: "disabled", microgridId: MG_A },
      { field: "cost_center", problem: "disabled", microgridId: MG_B },
    ]);
  });

  it("finds a customer group or territory that is a group", async () => {
    const { client } = clientOver(books({ "Customer Group": [{ name: "Electricity", is_group: 1 }], Territory: [{ name: "Uganda", is_group: 1 }] }));
    expect((await checkMapping(client, { company: COMPANY, mapping: MAPPING })).findings).toEqual([
      { field: "customer_group", problem: "is_group" },
      { field: "territory", problem: "is_group" },
    ]);
  });

  it("answers the first failed call in its fixed order, whichever came back first, and no findings", async () => {
    const { client } = clientOver(books({ Company: [] }), { Territory: "erpnext_forbidden", Item: "erpnext_timeout" });
    expect(await checkMapping(client, { company: COMPANY, mapping: MAPPING })).toEqual({
      findings: [],
      companyCurrency: null,
      error: { code: "erpnext_timeout" },
    });
  });

  it.each([
    ["a row with no name", books({ Item: [{ disabled: 0 }] })],
    ["a name twice", books({ Territory: [{ name: "Uganda", is_group: 0 }, { name: "Uganda", is_group: 0 }] })],
    ["a checkbox that is not one", books({ "Customer Group": [{ name: "Electricity", is_group: "yes" }] })],
    ["a unit that is not text", books({ Item: [{ name: "ELEC-SERVICE", disabled: 0, is_sales_item: 1, has_variants: 0, is_stock_item: 0, stock_uom: 3 }] })],
    ["a company's currency that is not a code", books({ Company: [{ name: COMPANY, default_currency: SECRET_TEXT }] })],
    ["a company with no currency", books({ Company: [{ name: COMPANY }] })],
    ["a unit's rule that is not a checkbox", books({ UOM: [{ name: "kWh", must_be_whole_number: "no" }] })],
  ])("answers %s as a bad response, without the books' words", async (_label, data) => {
    const { client } = clientOver(data, {}, ["Item", "Territory"]);
    const result = await checkMapping(client, { company: COMPANY, mapping: MAPPING });
    expect(result).toEqual({ findings: [], companyCurrency: null, error: { code: "erpnext_bad_response" } });
    expect(JSON.stringify(result)).not.toContain(SECRET_TEXT);
  });

  it("lets anything but the books' errors through, as a bug", async () => {
    const { client } = clientOver(books(), { Account: new TypeError("a bug") });
    await expect(checkMapping(client, { company: COMPANY, mapping: MAPPING })).rejects.toThrow(TypeError);
  });
});
