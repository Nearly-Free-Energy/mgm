/**
 * book-options.ts — the lists an organization manager picks the mapping
 * from, read live from the organization's books (RFC #494 § 7; the
 * decisions of 14 December 2026 on #494, item 3).
 *
 * Seven lists, each one `get_list` of the records that qualify for a field
 * of the mapping, by the rules checkMapping holds a saved mapping to
 * (./mapping-check.ts): change both together, so whatever is picked from a
 * list passes the check. `energyItems` is no list read of its own: the
 * items sold in kWh in units that take fractions, which the energy item and
 * tier items must be when tier lines are `quantity`, found with one more
 * read once the items are in, of the units they are sold and stocked in
 * (readWholeUnits, ./mapping-check.ts); an item whose unit must be a whole
 * number is left out of it and listed in `wholeUnitItems` instead, so a
 * page can say why an item sold in kWh cannot be picked (the check's
 * `whole_unit`). The service charge item, and in `amount` the
 * others, may be any of `items`. An account in a currency other than the
 * company's is left out after it is read, since the books' list cannot
 * say "this currency or none" in one filter: the company's currency is
 * read beside the lists, with the same call the check makes. Each list is
 * in name order and holds at most BOOK_OPTIONS_LIMIT records as read, so a
 * list cut to the limit may hold fewer once those accounts are left out;
 * `complete` says whether what was read was all of them.
 *
 * The names and labels are the books' own, shown to staff of the
 * organization whose books they are, which is what the lists are for. A
 * failure is a closed code (./errors.ts), never what the books said.
 *
 * Pure apart from the client it is handed: no database, no clock, no
 * server-only import.
 */
import type { CallOptions, ErpnextClient, ListFilter } from "./client";
import { ErpnextError, type ErpnextErrorCode } from "./errors";
import { isKwhUnit, lineUnits, readWholeUnits } from "./mapping-check";

/** The most records a list holds. A list with more says it is incomplete. */
export const BOOK_OPTIONS_LIMIT = 500;

/** One record a person may pick. */
export type BookOption = {
  /** Its name in the books, which the mapping stores. */
  name: string;
  /** An item's own name, where the books give one apart from its code. */
  label?: string;
  /** An account's currency. */
  currency?: string;
  /** The unit an item is sold in: its sales unit, or its stock unit where it has none. */
  uom?: string;
};

export type BookList = { options: BookOption[]; complete: boolean };

export const BOOK_LISTS = [
  "receivableAccounts",
  "incomeAccounts",
  "taxAccounts",
  "items",
  "costCenters",
  "customerGroups",
  "territories",
] as const;
export type BookListName = (typeof BOOK_LISTS)[number];

/**
 * Each list read; `energyItems`, those of `items` sold in kWh in units that
 * take fractions; and `wholeUnitItems`, those sold in kWh that are left out
 * of `energyItems` because a unit they are sold or stocked in must be a
 * whole number.
 */
export type BookOptions = Record<BookListName | "energyItems" | "wholeUnitItems", BookList>;

export type BookOptionsResult = { options: BookOptions } | { error: { code: ErpnextErrorCode } };

export type BookOptionsClient = Pick<ErpnextClient, "list">;

type Query = { doctype: string; fields: readonly string[]; filters: Record<string, ListFilter> };

const NOT_GROUP_ENABLED = { is_group: 0, disabled: 0 } as const;
const ACCOUNT_FIELDS = ["name", "account_currency"] as const;

/** Each list's query, in the order an error is answered. */
export function bookQueries(company: string): Record<BookListName, Query> {
  return {
    receivableAccounts: {
      doctype: "Account",
      fields: ACCOUNT_FIELDS,
      filters: { company, ...NOT_GROUP_ENABLED, account_type: "Receivable" },
    },
    incomeAccounts: { doctype: "Account", fields: ACCOUNT_FIELDS, filters: { company, ...NOT_GROUP_ENABLED, root_type: "Income" } },
    taxAccounts: {
      doctype: "Account",
      fields: ACCOUNT_FIELDS,
      filters: { company, ...NOT_GROUP_ENABLED, account_type: ["in", ["Tax", "Chargeable"]] },
    },
    items: {
      doctype: "Item",
      fields: ["name", "item_name", "stock_uom", "sales_uom"],
      filters: { disabled: 0, is_sales_item: 1, has_variants: 0, is_stock_item: 0 },
    },
    costCenters: { doctype: "Cost Center", fields: ["name"], filters: { company, ...NOT_GROUP_ENABLED } },
    customerGroups: { doctype: "Customer Group", fields: ["name"], filters: { is_group: 0 } },
    territories: { doctype: "Territory", fields: ["name"], filters: { is_group: 0 } },
  };
}

const CURRENCY = /^[A-Z]{3}$/;

/** A name or label as the books hold one: text of 1 to 140 characters. */
function name(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 140) throw new ErpnextError("erpnext_bad_response");
  return value;
}

function optional(value: unknown, check: (v: string) => boolean): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !check(value)) throw new ErpnextError("erpnext_bad_response");
  return value;
}

const shortText = (v: string) => v.length <= 140;

function option(row: Record<string, unknown>): BookOption {
  const out: BookOption = { name: name(row.name) };
  const label = optional(row.item_name, shortText);
  if (label !== undefined && label !== out.name) out.label = label;
  const currency = optional(row.account_currency, (v) => CURRENCY.test(v));
  if (currency !== undefined) out.currency = currency;
  const stockUom = optional(row.stock_uom, shortText);
  const uom = optional(row.sales_uom, shortText) ?? stockUom;
  if (uom !== undefined) out.uom = uom;
  return out;
}

/**
 * The company's currency, as checkMapping reads it: null when the books hold
 * no company of exactly this name (the account lists, filtered by it, are
 * then empty, and the check reports the company missing).
 */
async function readCompanyCurrency(client: BookOptionsClient, company: string, options: CallOptions): Promise<string | null> {
  const rows = await client.list("Company", { fields: ["name", "default_currency"], filters: { name: company }, limit: 2 }, options);
  const named = rows.filter((row) => row.name === company);
  if (named.length > 1) throw new ErpnextError("erpnext_bad_response");
  if (named.length === 0) return null;
  const currency = named[0].default_currency;
  if (typeof currency !== "string" || !CURRENCY.test(currency)) throw new ErpnextError("erpnext_bad_response");
  return currency;
}

const ACCOUNT_LISTS: ReadonlySet<BookListName> = new Set(["receivableAccounts", "incomeAccounts", "taxAccounts"]);

/** An account in another currency than the company's; one with none of its own is in the company's. */
function inCompanyCurrency(option: BookOption, currency: string | null): boolean {
  return currency === null || option.currency === undefined || option.currency === currency;
}

type ReadList = BookList & { rows: Record<string, unknown>[] };

async function readList(client: BookOptionsClient, query: Query, options: CallOptions): Promise<ReadList> {
  // One more than the limit, to tell a full list from a longer one.
  const rows = await client.list(
    query.doctype,
    { fields: query.fields, filters: query.filters, limit: BOOK_OPTIONS_LIMIT + 1, orderBy: "name asc" },
    options
  );
  const kept = rows.slice(0, BOOK_OPTIONS_LIMIT);
  return { options: kept.map(option), complete: rows.length <= BOOK_OPTIONS_LIMIT, rows: kept };
}

/**
 * Reads the company's currency and the seven lists at once, then the units
 * of the items sold in kWh. A failed call answers its code; when several
 * fail, the company's is answered first, then the first in BOOK_LISTS's
 * order, so an answer does not depend on which call came back first; the
 * units' read, which comes after, is answered after them.
 */
export async function listBookOptions(
  client: BookOptionsClient,
  input: { company: string; signal?: AbortSignal }
): Promise<BookOptionsResult> {
  const options: CallOptions = input.signal ? { signal: input.signal } : {};
  const queries = bookQueries(input.company);
  const [currency, ...lists] = await Promise.allSettled([
    readCompanyCurrency(client, input.company, options),
    ...BOOK_LISTS.map((list) => readList(client, queries[list], options)),
  ]);
  for (const outcome of [currency, ...lists]) {
    if (outcome.status === "rejected") {
      if (outcome.reason instanceof ErpnextError) return { error: { code: outcome.reason.code } };
      throw outcome.reason;
    }
  }
  const companyCurrency = currency.status === "fulfilled" ? currency.value : null;
  const out: Partial<BookOptions> = {};
  let itemRows: Record<string, unknown>[] = [];
  for (const [i, outcome] of lists.entries()) {
    if (outcome.status !== "fulfilled") continue;
    const list = BOOK_LISTS[i];
    const { rows, ...read } = outcome.value;
    if (list === "items") itemRows = rows;
    out[list] = ACCOUNT_LISTS.has(list)
      ? { ...read, options: read.options.filter((o) => inCompanyCurrency(o, companyCurrency)) }
      : read;
  }
  const items = out.items as BookList;
  // The items sold in kWh, with the units each line of them is checked
  // against (the options and rows are in the same order).
  const kwh = items.options
    .map((o, i) => ({ option: o, units: lineUnits(itemRows[i]) }))
    .filter(({ option }) => isKwhUnit(option.uom));
  let wholeUnits: Set<string>;
  try {
    wholeUnits = await readWholeUnits(client, new Set(kwh.flatMap(({ units }) => units)), options);
  } catch (error) {
    if (error instanceof ErpnextError) return { error: { code: error.code } };
    throw error;
  }
  const whole = ({ units }: (typeof kwh)[number]) => units.some((u) => wholeUnits.has(u));
  out.energyItems = { options: kwh.filter((k) => !whole(k)).map(({ option }) => option), complete: items.complete };
  out.wholeUnitItems = { options: kwh.filter(whole).map(({ option }) => option), complete: items.complete };
  return { options: out as BookOptions };
}
