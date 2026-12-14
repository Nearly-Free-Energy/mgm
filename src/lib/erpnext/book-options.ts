/**
 * book-options.ts — the lists an organization manager picks the mapping
 * from, read live from the organization's books (RFC #494 § 7; the
 * decisions of 14 December 2026 on #494, item 3).
 *
 * Seven lists, each one `get_list` of the records that qualify for a field
 * of the mapping, by the rules checkMapping holds a saved mapping to
 * (./mapping-check.ts): change both together, so whatever is picked from a
 * list passes the check. Each list is in name order and holds at most
 * BOOK_OPTIONS_LIMIT records; `complete` says whether that was all of them.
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
  /** An item's stock unit, so a person sees which energy item is sold in kWh. */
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

export type BookOptions = Record<BookListName, BookList>;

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
      fields: ["name", "item_name", "stock_uom"],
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
  const uom = optional(row.stock_uom, shortText);
  if (uom !== undefined) out.uom = uom;
  return out;
}

async function readList(client: BookOptionsClient, query: Query, options: CallOptions): Promise<BookList> {
  // One more than the limit, to tell a full list from a longer one.
  const rows = await client.list(
    query.doctype,
    { fields: query.fields, filters: query.filters, limit: BOOK_OPTIONS_LIMIT + 1, orderBy: "name asc" },
    options
  );
  return { options: rows.slice(0, BOOK_OPTIONS_LIMIT).map(option), complete: rows.length <= BOOK_OPTIONS_LIMIT };
}

/**
 * Reads the seven lists at once. A failed call answers its code; when
 * several fail, the first in BOOK_LISTS's order is answered, so an answer
 * does not depend on which call came back first.
 */
export async function listBookOptions(
  client: BookOptionsClient,
  input: { company: string; signal?: AbortSignal }
): Promise<BookOptionsResult> {
  const options: CallOptions = input.signal ? { signal: input.signal } : {};
  const queries = bookQueries(input.company);
  const settled = await Promise.allSettled(BOOK_LISTS.map((list) => readList(client, queries[list], options)));
  const out: Partial<BookOptions> = {};
  for (const [i, outcome] of settled.entries()) {
    if (outcome.status === "rejected") {
      if (outcome.reason instanceof ErpnextError) return { error: { code: outcome.reason.code } };
      throw outcome.reason;
    }
    out[BOOK_LISTS[i]] = outcome.value;
  }
  return { options: out as BookOptions };
}
