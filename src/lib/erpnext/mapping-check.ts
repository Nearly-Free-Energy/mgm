/**
 * mapping-check.ts — whether an organization's saved mapping names records
 * its books hold and can use (RFC #494 § 7; the decisions of 14 December
 * 2026 on #494, item 3: the mapping is checked against the books before
 * each run).
 *
 * The connection test runs it after the connection passes, so one Test
 * answers whether posting can work. It records nothing. The erpnext-sync
 * job runs it for each organization before it claims any posting
 * (./sync-org.ts, step 4), so the two never disagree, and a run whose
 * check fails or finds anything touches no posting. If the job stops
 * running it, revisit why the test records nothing for the mapping
 * (capability.ts, runTest step 5).
 *
 * Every call is a read: one `get_list` per doctype with names to check,
 * filtered to exactly those names, all at once, and then, for `quantity`
 * tier lines, one of the units the energy and tier items are sold and
 * stocked in. What a record must be:
 *
 *   - the company: there, of exactly the connection's name; its currency
 *     is the one bills must be in (`companyCurrency`);
 *   - an account: there, the company's, not a group, not disabled, of its
 *     kind (receivable: account type Receivable, the only one the books
 *     take as a Sales Invoice's `debit_to`; income: root type Income; tax:
 *     account type Tax or Chargeable), and in the company's currency;
 *   - an item (the energy item, the service charge item, a tier's item):
 *     there, not disabled, a sales item, not a template of variants and not
 *     a stock item (an invoice that does not update stock leaves a stock
 *     item waiting for a delivery note); and, for the energy item and a
 *     tier's item when tier lines are `quantity`, sold in kWh: its sales
 *     unit, or its stock unit where it has none, is one of KWH_UNITS,
 *     and neither that unit nor its stock unit is a UOM marked "Must be
 *     whole number": a tier's kWh has three decimals, and the books refuse
 *     a line whose unit, or whose stock unit's quantity, must be whole
 *     (ERPNext's validate_uom_is_integer checks both). That takes one more
 *     read, of the UOM records those units name, once the items are read.
 *     mapping.ts sends a tier's kWh as the quantity and no unit, so the
 *     books take the item's own; if it ever sends a unit, revisit this;
 *   - a cost centre: there, the company's, not a group, not disabled;
 *   - a customer group or territory: there, not a group.
 *
 * The book-options lists (./book-options.ts) filter by the same rules, so
 * whatever a person picks from them passes here; change both together.
 * Their `energyItems` are the items sold in kWh, for the energy item and
 * the tier items; `items` serve the service charge item, and the others
 * too when tier lines are `amount`.
 *
 * Pure apart from the client it is handed: no database, no clock, no
 * server-only import. Names are compared exactly, here, since the books'
 * database ignores case. Nothing the books said leaves it but the
 * company's currency code and closed codes.
 */
import type { CallOptions, ErpnextClient } from "./client";
import { ErpnextError, type ErpnextErrorCode } from "./errors";
import type { StoredMapping } from "./mapping";

/** The mapping's fields, in the order findings are reported. */
export const MAPPING_FIELDS = [
  "company",
  "receivable_account",
  "income_account",
  "tax_account",
  "energy_item",
  "service_charge_item",
  "tier_item",
  "cost_center",
  "customer_group",
  "territory",
] as const;
export type MappingField = (typeof MAPPING_FIELDS)[number];

/** What can be wrong with one entry, in the order it is judged: an entry is reported for its first. */
export const MAPPING_PROBLEMS = [
  "missing",
  "wrong_company",
  "is_group",
  "disabled",
  "wrong_type",
  "wrong_currency",
  "wrong_unit",
  "whole_unit",
] as const;
export type MappingProblem = (typeof MAPPING_PROBLEMS)[number];

/** One entry of the mapping the books cannot use, with the microgrid or tier it is for. */
export type MappingFinding = {
  field: MappingField;
  problem: MappingProblem;
  microgridId?: string;
  tier?: number;
};

export type MappingCheckResult = {
  /** Entries the books cannot use; empty when the mapping matches them. */
  findings: MappingFinding[];
  /** The company's currency as the books state it, when the company was found. */
  companyCurrency: string | null;
  /** The books' error, when a call failed; the findings are then empty. */
  error?: { code: ErpnextErrorCode };
};

/** The calls the check makes; an ErpnextClient has them. */
export type MappingCheckClient = Pick<ErpnextClient, "list">;

export type MappingCheckInput = {
  /** The company named on the connection. */
  company: string;
  mapping: StoredMapping;
  /** Ends every call at the caller's deadline. */
  signal?: AbortSignal;
};

type Row = Record<string, unknown>;

/**
 * The unit names an energy item may be sold in for `quantity` tier lines,
 * compared ignoring case, as the books' database compares names: "kWh",
 * and "Kilowatt-Hour", the name ERPNext's own list of units gives it.
 */
export const KWH_UNITS = ["kWh", "Kilowatt-Hour"] as const;

/** Whether a unit name is kWh. */
export function isKwhUnit(unit: string | null | undefined): boolean {
  if (!unit) return false;
  const lower = unit.toLowerCase();
  return KWH_UNITS.some((name) => name.toLowerCase() === lower);
}

const CURRENCY = /^[A-Z]{3}$/;

/** Frappe's checkboxes: 0 or 1, sometimes a boolean, absent when unset. */
function flag(value: unknown): boolean {
  if (value === undefined || value === null || value === 0 || value === false) return false;
  if (value === 1 || value === true) return true;
  throw new ErpnextError("erpnext_bad_response");
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new ErpnextError("erpnext_bad_response");
  return value;
}

/** The rows by their exact name; a row with no name, or a name twice, is not an answer MGM reads. */
function byName(rows: Row[]): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const row of rows) {
    if (typeof row.name !== "string" || row.name === "" || out.has(row.name)) throw new ErpnextError("erpnext_bad_response");
    out.set(row.name, row);
  }
  return out;
}

/** The named records of a doctype, by exact name; no call when there are none to check. */
async function read(
  client: MappingCheckClient,
  doctype: string,
  names: ReadonlySet<string>,
  fields: readonly string[],
  options: CallOptions
): Promise<Map<string, Row>> {
  if (names.size === 0) return new Map();
  const wanted = [...names].sort();
  const rows = await client.list(doctype, { fields, filters: { name: ["in", wanted] }, limit: wanted.length }, options);
  return byName(rows);
}

type AccountKind = "receivable_account" | "income_account" | "tax_account";

function accountProblem(row: Row | undefined, kind: AccountKind, company: string, currency: string | null): MappingProblem | null {
  if (!row) return "missing";
  if (optionalText(row.company) !== company) return "wrong_company";
  if (flag(row.is_group)) return "is_group";
  if (flag(row.disabled)) return "disabled";
  const accountType = optionalText(row.account_type);
  const rootType = optionalText(row.root_type);
  const ofKind =
    kind === "receivable_account"
      ? accountType === "Receivable"
      : kind === "income_account"
        ? rootType === "Income"
        : accountType === "Tax" || accountType === "Chargeable";
  if (!ofKind) return "wrong_type";
  // An account with no currency of its own is in the company's.
  const accountCurrency = optionalText(row.account_currency);
  if (currency !== null && accountCurrency !== null && accountCurrency !== currency) return "wrong_currency";
  return null;
}

/** The unit an item is sold in: its sales unit, or its stock unit where it has none, as the books choose. */
export function soldUnit(row: Row): string | null {
  return optionalText(row.sales_uom) ?? optionalText(row.stock_uom);
}

/**
 * The units the books check a line of the item against when it is sent with
 * no unit: the unit it is sold in (the line's `uom`) and its stock unit (the
 * line's `stock_uom`), each once.
 */
export function lineUnits(row: Row): string[] {
  const units = [soldUnit(row), optionalText(row.stock_uom)].filter((u): u is string => u !== null);
  return [...new Set(units)];
}

/**
 * Of `units`, those the books mark "Must be whole number", read in one call
 * filtered to exactly those names (no call for none). A unit the books do
 * not hold is not one: the books then check nothing for it.
 */
export async function readWholeUnits(
  client: MappingCheckClient,
  units: ReadonlySet<string>,
  options: CallOptions
): Promise<Set<string>> {
  const rows = await read(client, "UOM", units, ["name", "must_be_whole_number"], options);
  const whole = new Set<string>();
  for (const [unit, row] of rows) if (flag(row.must_be_whole_number)) whole.add(unit);
  return whole;
}

/**
 * `inKwh`: the item's quantity is a tier's kWh, so it must be sold in kWh,
 * in units that take fractions (`wholeUnits`, the units that must be whole).
 */
function itemProblem(row: Row | undefined, inKwh: boolean, wholeUnits: ReadonlySet<string>): MappingProblem | null {
  if (!row) return "missing";
  if (flag(row.disabled)) return "disabled";
  if (!flag(row.is_sales_item) || flag(row.has_variants) || flag(row.is_stock_item)) return "wrong_type";
  // Read whether or not it is asked, so a malformed unit is a bad response either way.
  const units = lineUnits(row);
  if (inKwh && !isKwhUnit(soldUnit(row))) return "wrong_unit";
  if (inKwh && units.some((unit) => wholeUnits.has(unit))) return "whole_unit";
  return null;
}

function costCenterProblem(row: Row | undefined, company: string): MappingProblem | null {
  if (!row) return "missing";
  if (optionalText(row.company) !== company) return "wrong_company";
  if (flag(row.is_group)) return "is_group";
  if (flag(row.disabled)) return "disabled";
  return null;
}

function treeProblem(row: Row | undefined): MappingProblem | null {
  if (!row) return "missing";
  if (flag(row.is_group)) return "is_group";
  return null;
}

/**
 * Checks the mapping against the books. A failed call answers its code and
 * no findings, since findings read in part would mislead; when several
 * fail, the first in the order the doctypes are listed here is answered,
 * so an answer does not depend on which call came back first. The units'
 * read comes after the others and is answered after them.
 */
export async function checkMapping(client: MappingCheckClient, input: MappingCheckInput): Promise<MappingCheckResult> {
  const { mapping, company } = input;
  const options: CallOptions = input.signal ? { signal: input.signal } : {};

  const accounts = new Set<string>();
  for (const name of [mapping.receivableAccount, mapping.incomeAccount, mapping.taxAccount]) if (name) accounts.add(name);
  const tierEntries = Object.entries(mapping.tierItems)
    .map(([tier, item]) => ({ tier: Number(tier), item }))
    .sort((a, b) => a.tier - b.tier);
  const items = new Set<string>([mapping.energyItem]);
  if (mapping.serviceChargeItem) items.add(mapping.serviceChargeItem);
  for (const { item } of tierEntries) items.add(item);
  const costEntries = Object.entries(mapping.costCenters)
    .map(([microgridId, costCenter]) => ({ microgridId, costCenter }))
    .sort((a, b) => (a.microgridId < b.microgridId ? -1 : a.microgridId > b.microgridId ? 1 : 0));
  const costCenters = new Set(costEntries.map((e) => e.costCenter));
  const groups = new Set(mapping.customerGroup ? [mapping.customerGroup] : []);
  const territories = new Set(mapping.territory ? [mapping.territory] : []);

  // In the order an error is answered.
  const settled = await Promise.allSettled([
    client.list("Company", { fields: ["name", "default_currency"], filters: { name: company }, limit: 2 }, options),
    read(client, "Account", accounts, ["name", "company", "is_group", "disabled", "root_type", "account_type", "account_currency"], options),
    read(client, "Item", items, ["name", "disabled", "is_sales_item", "has_variants", "is_stock_item", "stock_uom", "sales_uom"], options),
    read(client, "Cost Center", costCenters, ["name", "company", "is_group", "disabled"], options),
    read(client, "Customer Group", groups, ["name", "is_group"], options),
    read(client, "Territory", territories, ["name", "is_group"], options),
  ]);
  for (const outcome of settled) {
    if (outcome.status === "rejected") {
      if (outcome.reason instanceof ErpnextError) return { findings: [], companyCurrency: null, error: { code: outcome.reason.code } };
      throw outcome.reason;
    }
  }
  const [companyRows, accountRows, itemRows, costCenterRows, groupRows, territoryRows] = settled.map((outcome) =>
    outcome.status === "fulfilled" ? outcome.value : null
  ) as [Row[], Map<string, Row>, Map<string, Row>, Map<string, Row>, Map<string, Row>, Map<string, Row>];

  try {
    const findings: MappingFinding[] = [];
    const add = (field: MappingField, problem: MappingProblem | null, at: Pick<MappingFinding, "microgridId" | "tier"> = {}) => {
      if (problem) findings.push({ field, problem, ...at });
    };

    // The company: the one of exactly the connection's name, and its currency.
    let companyCurrency: string | null = null;
    const companyRow = byName(companyRows).get(company);
    if (companyRow) {
      const currency = optionalText(companyRow.default_currency);
      if (currency === null || !CURRENCY.test(currency)) throw new ErpnextError("erpnext_bad_response");
      companyCurrency = currency;
    } else {
      add("company", "missing");
    }

    // The units the kWh items are sold and stocked in, for `quantity` lines.
    // A service charge line is always quantity 1, so its item's unit is not asked.
    const inKwh = mapping.lineShape === "quantity";
    const kwhUnits = new Set<string>();
    if (inKwh) {
      for (const name of [mapping.energyItem, ...tierEntries.map((e) => e.item)]) {
        const row = itemRows.get(name);
        if (row) for (const unit of lineUnits(row)) kwhUnits.add(unit);
      }
    }
    const wholeUnits = await readWholeUnits(client, kwhUnits, options);

    add("receivable_account", accountProblem(accountRows.get(mapping.receivableAccount), "receivable_account", company, companyCurrency));
    add("income_account", accountProblem(accountRows.get(mapping.incomeAccount), "income_account", company, companyCurrency));
    if (mapping.taxAccount) {
      add("tax_account", accountProblem(accountRows.get(mapping.taxAccount), "tax_account", company, companyCurrency));
    }
    add("energy_item", itemProblem(itemRows.get(mapping.energyItem), inKwh, wholeUnits));
    if (mapping.serviceChargeItem) {
      add("service_charge_item", itemProblem(itemRows.get(mapping.serviceChargeItem), false, wholeUnits));
    }
    for (const { tier, item } of tierEntries) add("tier_item", itemProblem(itemRows.get(item), inKwh, wholeUnits), { tier });
    for (const { microgridId, costCenter } of costEntries) {
      add("cost_center", costCenterProblem(costCenterRows.get(costCenter), company), { microgridId });
    }
    if (mapping.customerGroup) add("customer_group", treeProblem(groupRows.get(mapping.customerGroup)));
    if (mapping.territory) add("territory", treeProblem(territoryRows.get(mapping.territory)));
    return { findings, companyCurrency };
  } catch (error) {
    if (error instanceof ErpnextError) return { findings: [], companyCurrency: null, error: { code: error.code } };
    throw error;
  }
}

/**
 * Each field as a test's answer names it, and, for the two kept per
 * microgrid or tier, its plural. Short on purpose: a test's `error` must
 * reach a person whole within the GUI host's 300 characters (failureOf in
 * src/lib/gui/host/client/invoke.ts), which __tests__/responses.test.ts
 * checks for every set of fields at their largest counts. The findings
 * themselves say which entry and what is wrong with it; the plugin page
 * (docs/plugins/erpnext.md) says what each problem means.
 */
export const MAPPING_FIELD_WORDS: Record<MappingField, { one: string; many?: string }> = {
  company: { one: "the company" },
  receivable_account: { one: "the receivable account" },
  income_account: { one: "the income account" },
  tax_account: { one: "the tax account" },
  energy_item: { one: "the energy item" },
  service_charge_item: { one: "the service charge item" },
  tier_item: { one: "1 tier item", many: "tier items" },
  cost_center: { one: "1 cost centre", many: "cost centres" },
  customer_group: { one: "the customer group" },
  territory: { one: "the territory" },
};

/** "a", "a and b", "a, b and c". */
function listed(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The fields the findings are about, in field order, each once, with a
 * count for tier items and cost centres: "the receivable account, 2 tier
 * items and 3 cost centres". Empty for no findings.
 */
export function describeMappingFindings(findings: readonly MappingFinding[]): string {
  const counts = new Map<MappingField, number>();
  for (const finding of findings) counts.set(finding.field, (counts.get(finding.field) ?? 0) + 1);
  return listed(
    MAPPING_FIELDS.filter((field) => counts.has(field)).map((field) => {
      const words = MAPPING_FIELD_WORDS[field];
      const count = counts.get(field) ?? 0;
      return count > 1 && words.many ? `${count} ${words.many}` : words.one;
    })
  );
}
