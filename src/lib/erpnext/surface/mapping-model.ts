/**
 * mapping-model.ts — an organization's ERPNext account mapping, as a
 * `record` view model (`erpnext.mapping`, RFC #494 § 7; the decisions of 14
 * December 2026 on #494, item 3).
 *
 * Pure: no server-only import, no clock, no I/O. Sections for the accounts,
 * the items, how a tier's line is written, the customers MGM creates, and
 * one field per microgrid for its cost centre (`cost_center_<microgrid id>`,
 * the view's declared prefix), from the stored mapping; and a section on
 * the books' lists, which the page reads live and hands the bespoke form in
 * the `erpnext.mapping@1` ext (./mapping-ext.ts), so the person picks each
 * name from the books' own records. Where the lists cannot be read, the
 * form still takes a typed name, and the connection test checks it.
 *
 * The one action is save-mapping, whose form starts at the stored mapping
 * or, with none saved, at quantity lines, no contact details and no lists.
 * A PUT that replaces the whole mapping, so it is started from this view
 * (`startsFrom: "view"`).
 *
 * The notice says what is missing: no connection; the connection changed
 * while its lists were read; the lists could not be read (the books' closed
 * code's words); a list cut at its 500; no item a quantity line can use
 * while lines are by quantity (none sold in kWh, or every one in a unit that
 * must be a whole number); a saved name the books' whole list does not
 * hold; a saved energy or tier item a quantity line cannot use; microgrids
 * past the 500 listed. A microgrid moved to another organization is in
 * neither the stored mapping (fn_erpnext_mapping_snapshot leaves it out)
 * nor the organization's microgrids, so it is not shown, and the next save
 * drops its row.
 */
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import type { Tone } from "@/lib/gui/contract";
import type { BookList, BookListName, BookOptionsResult } from "../book-options";
import type { ErpnextSetup } from "../capability";
import { ERPNEXT_ERROR_MESSAGES } from "../errors";
import type { StoredMapping } from "../mapping";
import { MAPPING_COST_CENTERS_MAX } from "../schemas";
import { MAPPING_EXT_OPTIONS_MAX, MAPPING_EXT_SCHEMA, MAPPING_EXT_TEXT_MAX, type MappingExtData } from "./mapping-ext";
import { SAVE_MAPPING_ACTION, setupLink } from "./names";
import type { MicrogridLabel } from "./labels";

export const MAPPING_KEYS = [
  "receivable_account",
  "income_account",
  "tax_account",
  "energy_item",
  "service_charge_item",
  "tier_items",
  "line_shape",
  "customer_group",
  "territory",
  "customer_contact",
  "lists",
] as const;
export const COST_CENTER_PREFIX = "cost_center_";

export const MAPPING_TITLE = "Account mapping";

const LIST_TITLES: Readonly<Record<BookListName, string>> = {
  receivableAccounts: "receivable accounts",
  incomeAccounts: "income accounts",
  taxAccounts: "tax accounts",
  items: "items",
  costCenters: "cost centres",
  customerGroups: "customer groups",
  territories: "territories",
};

/** What the page knows of the books' lists. */
export type ListsRead = { state: "not_connected" } | { state: "changed" } | { state: "read"; result: BookOptionsResult };

/** A list as the ext carries it: names that fit, labels cut, kWh items marked (`kwh` usable, `whole` not). */
function extList(
  list: BookList,
  kwh: ReadonlySet<string> | null,
  whole: ReadonlySet<string> | null
): MappingExtData["lists"] extends infer L ? (L extends Record<string, infer V> ? V : never) : never {
  const cut = (s: string | undefined) => (s && s.length > 0 ? s.slice(0, MAPPING_EXT_TEXT_MAX) : undefined);
  const options = list.options
    .filter((o) => o.name.length > 0 && o.name.length <= MAPPING_EXT_TEXT_MAX)
    .slice(0, MAPPING_EXT_OPTIONS_MAX)
    .map((o) => {
      const label = cut(o.label);
      const currency = cut(o.currency);
      const uom = cut(o.uom);
      return {
        name: o.name,
        ...(label && label !== o.name ? { label } : {}),
        ...(currency ? { currency } : {}),
        ...(uom ? { uom } : {}),
        ...(kwh?.has(o.name) ? { kwh: true } : {}),
        ...(whole?.has(o.name) ? { whole: true } : {}),
      };
    });
  return { options, complete: list.complete && options.length === list.options.length };
}

/** The saved names, each with the list it is picked from. */
function savedNames(m: StoredMapping): [string, BookListName, string][] {
  const out: [string, BookListName, string][] = [
    ["Receivable account", "receivableAccounts", m.receivableAccount],
    ["Income account", "incomeAccounts", m.incomeAccount],
    ["Energy item", "items", m.energyItem],
  ];
  if (m.taxAccount) out.push(["Tax account", "taxAccounts", m.taxAccount]);
  if (m.serviceChargeItem) out.push(["Service charge item", "items", m.serviceChargeItem]);
  if (m.customerGroup) out.push(["Customer group", "customerGroups", m.customerGroup]);
  if (m.territory) out.push(["Territory", "territories", m.territory]);
  for (const cc of Object.values(m.costCenters)) out.push(["Cost centre", "costCenters", cc]);
  for (const [tier, item] of Object.entries(m.tierItems)) out.push([`Tier ${tier}'s item`, "items", item]);
  return out;
}

/** The stored mapping as the save action's body, or the starting values with none saved. */
export function mappingPrefill(m: StoredMapping | null) {
  if (!m) return { line_shape: "quantity", customer_contact: false, cost_centers: [], tier_items: [] };
  return {
    receivable_account: m.receivableAccount,
    income_account: m.incomeAccount,
    ...(m.taxAccount ? { tax_account: m.taxAccount } : {}),
    energy_item: m.energyItem,
    ...(m.serviceChargeItem ? { service_charge_item: m.serviceChargeItem } : {}),
    line_shape: m.lineShape,
    ...(m.customerGroup ? { customer_group: m.customerGroup } : {}),
    ...(m.territory ? { territory: m.territory } : {}),
    customer_contact: m.customerContact,
    cost_centers: Object.entries(m.costCenters)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([microgrid_id, cost_center]) => ({ microgrid_id, cost_center })),
    tier_items: Object.entries(m.tierItems)
      .map(([tier, item]) => ({ tier: Number(tier), item }))
      .sort((a, b) => a.tier - b.tier),
  };
}

/** The most missing names the notice spells out; the rest are counted. */
const MISSING_NAMED = 5;

const TONE_RANK: Readonly<Record<Tone, number>> = { neutral: 0, accent: 0, info: 1, success: 1, warning: 2, danger: 3 };

export function buildMappingModel({
  organizationId,
  setup,
  lists,
  microgrids,
  fmt,
}: {
  organizationId: string;
  setup: ErpnextSetup;
  lists: ListsRead;
  /** The organization's microgrids by name, at most MAPPING_COST_CENTERS_MAX and one more when there are more. */
  microgrids: readonly MicrogridLabel[];
  fmt: Fmt;
}): LoadedModel<"record"> {
  const params = { id: organizationId };
  const m = setup.mapping;
  const named = (v: string | null | undefined, none: string) => (v ? fmt.text(v) : fmt.text(none));
  const shown = microgrids.slice(0, MAPPING_COST_CENTERS_MAX);
  const notices: { tone: Tone; text: string }[] = [];

  let ext: MappingExtData;
  const microgridsExt = shown.map((g) => ({ id: g.id, name: g.name.slice(0, 200) }));
  if (lists.state === "not_connected" || !setup.connection) {
    notices.push({ tone: "info", text: "Save the connection to the books first; the mapping is picked from their own lists." });
    ext = { read: { state: "not_connected", error: null }, lists: null, microgrids: microgridsExt };
  } else if (lists.state === "changed") {
    notices.push({
      tone: "warning",
      text: "The connection changed while its lists were read. Reload the page to pick from the books it names now; names can still be typed.",
    });
    ext = { read: { state: "failed", error: null }, lists: null, microgrids: microgridsExt };
  } else if ("error" in lists.result) {
    const code = lists.result.error.code;
    notices.push({
      tone: "warning",
      text: `The books' lists could not be read: ${ERPNEXT_ERROR_MESSAGES[code]} Names can still be typed; the connection test checks them.`,
    });
    ext = { read: { state: "failed", error: code }, lists: null, microgrids: microgridsExt };
  } else {
    const options = lists.result.options;
    const kwh = new Set(options.energyItems.options.map((o) => o.name));
    const whole = new Set(options.wholeUnitItems.options.map((o) => o.name));
    const built = Object.fromEntries(
      (Object.keys(LIST_TITLES) as BookListName[]).map((name) => [
        name,
        extList(options[name], name === "items" ? kwh : null, name === "items" ? whole : null),
      ])
    ) as NonNullable<MappingExtData["lists"]>;
    ext = { read: { state: "read", error: null }, lists: built, microgrids: microgridsExt };
    const cutLists = (Object.keys(LIST_TITLES) as BookListName[]).filter((name) => !built[name].complete);
    if (cutLists.length) {
      notices.push({
        tone: "info",
        text: `The books hold more ${cutLists.map((n) => LIST_TITLES[n]).join(", ")} than the ${MAPPING_EXT_OPTIONS_MAX} listed; type a name that is not listed.`,
      });
    }
    const quantity = (m?.lineShape ?? "quantity") === "quantity";
    if (quantity && options.energyItems.options.length === 0 && options.energyItems.complete) {
      notices.push({
        tone: "warning",
        text:
          options.wholeUnitItems.options.length > 0
            ? `The books' items sold in kWh are in a unit marked "Must be whole number", which lines by quantity cannot use (each line's kWh has three decimals). Untick it on that unit (UOM) in ERPNext and reload, or choose lines by amount, which take any sales item.`
            : "The books hold no sales item sold in kWh, which lines by quantity need. Create one in ERPNext (unit kWh), or choose lines by amount, which take any sales item.",
      });
    }
    if (m && quantity) {
      // Listed among the items, but not one a quantity line can use (the check's wrong_unit or whole_unit).
      const unusable = [["Energy item", m.energyItem] as const, ...Object.entries(m.tierItems).map(([tier, item]) => [`Tier ${tier}'s item`, item] as const)]
        .filter(([, name]) => built.items.complete && built.items.options.some((o) => o.name === name) && !kwh.has(name));
      if (unusable.length) {
        notices.push({
          tone: "warning",
          text: `Lines by quantity need items sold in kWh in a unit that takes fractions, and ${unusable
            .slice(0, MISSING_NAMED)
            .map(([label, name]) => `${label.toLowerCase()} "${name}"`)
            .join(", ")}${unusable.length > MISSING_NAMED ? ` and ${unusable.length - MISSING_NAMED} more` : ""} ${unusable.length === 1 ? "is" : "are"} not. Check the unit in ERPNext, pick another, or choose lines by amount.`,
        });
      }
    }
    if (m) {
      const missing = savedNames(m).filter(([, list, name]) => built[list].complete && !built[list].options.some((o) => o.name === name));
      if (missing.length) {
        notices.push({
          tone: "warning",
          text: `The books do not list ${missing
            .slice(0, MISSING_NAMED)
            .map(([label, , name]) => `${label.toLowerCase()} "${name}"`)
            .join(", ")}${missing.length > MISSING_NAMED ? ` and ${missing.length - MISSING_NAMED} more` : ""}. Pick another, or check it in ERPNext.`,
        });
      }
    }
  }
  if (microgrids.length > MAPPING_COST_CENTERS_MAX) {
    notices.push({ tone: "info", text: `Only the first ${MAPPING_COST_CENTERS_MAX} microgrids are listed.` });
  }
  const tone = notices.reduce<Tone>((worst, line) => (TONE_RANK[line.tone] > TONE_RANK[worst] ? line.tone : worst), "neutral");

  const tiers = m
    ? Object.entries(m.tierItems)
        .map(([tier, item]) => [Number(tier), item] as const)
        .sort(([a], [b]) => a - b)
        .map(([tier, item]) => `Tier ${tier}: ${item}`)
        .join("; ")
    : "";

  return {
    title: MAPPING_TITLE,
    subtitle:
      "The names, in the organization's books, of the accounts and items a bill's parts go to. A bill the mapping cannot record is held until it can.",
    actions: setup.connection
      ? [{ action: SAVE_MAPPING_ACTION.id, params, label: m ? "Change mapping" : "Save mapping", prefill: mappingPrefill(m) }]
      : [],
    links: [setupLink(organizationId)],
    ...(notices.length ? { notice: { tone, text: notices.map((line) => line.text).join("\n") } } : {}),
    body: {
      sections: [
        {
          title: "Accounts",
          fields: [
            { key: "receivable_account", label: "Receivable account", value: m ? fmt.text(m.receivableAccount) : fmt.empty() },
            { key: "income_account", label: "Income account", value: m ? fmt.text(m.incomeAccount) : fmt.empty() },
            { key: "tax_account", label: "Tax account", value: m ? named(m.taxAccount, "None: a bill with tax is held") : fmt.empty() },
          ],
        },
        {
          title: "Items",
          fields: [
            { key: "energy_item", label: "Energy item", value: m ? fmt.text(m.energyItem) : fmt.empty() },
            {
              key: "service_charge_item",
              label: "Service charge item",
              value: m ? named(m.serviceChargeItem, "None: a bill with a service charge is held") : fmt.empty(),
            },
            { key: "tier_items", label: "Tiers with their own item", value: tiers ? fmt.text(tiers) : fmt.text("None") },
          ],
        },
        {
          title: "Lines",
          fields: [
            {
              key: "line_shape",
              label: "Tier lines",
              value: m
                ? fmt.text(m.lineShape === "amount" ? "Each tier's amount as MGM calculated it" : "Each tier's kWh at its rate")
                : fmt.empty(),
            },
          ],
        },
        {
          title: "Customers MGM creates",
          fields: [
            { key: "customer_group", label: "Customer group", value: m ? named(m.customerGroup, "The books' default") : fmt.empty() },
            { key: "territory", label: "Territory", value: m ? named(m.territory, "The books' default") : fmt.empty() },
            {
              key: "customer_contact",
              label: "Contact details",
              value: m ? fmt.text(m.customerContact ? "Sent" : "Not sent") : fmt.empty(),
            },
          ],
        },
        {
          title: "Cost centres",
          fields: shown.map((g) => ({
            key: `${COST_CENTER_PREFIX}${g.id}`,
            label: g.name,
            value: m?.costCenters[g.id] ? fmt.text(m.costCenters[g.id]) : fmt.text("None: its bills are held"),
          })),
        },
        {
          title: "From your books",
          fields: [
            {
              key: "lists",
              label: "Lists",
              value: fmt.text(
                ext.read.state === "read"
                  ? "Read from ERPNext just now; the form picks from them."
                  : ext.read.state === "failed"
                    ? "Could not be read; names are typed."
                    : "Not read: no connection is saved."
              ),
            },
          ],
        },
      ],
    },
    ext: { schema: MAPPING_EXT_SCHEMA, data: ext },
  };
}
