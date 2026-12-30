/**
 * Body schemas for the ERPNext plugin's write actions (RFC #494 § 4.3, § 14
 * amendment 10). The routes under /api/organizations/[id]/erpnext parse with
 * these (parseJsonBody), and ERPNEXT_SURFACE's actions (./surface.ts) take
 * their input from them, so the catalog's schema and the route's parse are
 * one definition: gui-surface.test.ts check 2 holds the two together. A
 * change to a schema's JSON Schema is a new input version: bump its
 * constant (__tests__/schemas.test.ts pins each version's shape).
 *
 * Shape and size only. Whether an address, company, key or secret is one
 * the books can be called with is the database's to decide
 * (fn_erpnext_save_connection, 20261214100000), answered by its own codes
 * with a field (`erpnext_invalid_base_url` and the rest, ./refusals.ts), as
 * is whether a mapping's names and microgrids may be saved
 * (fn_erpnext_save_mapping, 20261214120000).
 *
 * Client-safe: its only runtime import is zod.
 */
import { z } from "zod";
import { isCalendarDateKey } from "@/lib/timezone/day-key";

const bodyError = (issue: { code: string; keys?: string[] }) =>
  issue.code === "unrecognized_keys" ? `Unknown field: ${(issue.keys ?? []).join(", ")}` : "Request body must be an object";

const text = (field: string, max: number) =>
  z
    .string({ error: `${field} must be text.` })
    .max(max, { error: `${field} is longer than ${max} characters.` });

/**
 * PUT /api/organizations/[id]/erpnext/connection: save the organization's
 * connection to its books. The organization comes from the path.
 *
 * `api_secret` is write-only: the catalog and the form describe it, and
 * nothing ever shows or prefills it. Left out, or blank, keeps the saved
 * secret, which the database allows only while the address is unchanged
 * (erpnext_secret_required). Any save that passes a secret makes the
 * connection unverified, the same secret included, so a form sends one
 * only when the person typed it.
 */
export const SaveConnectionBody = z.strictObject(
  {
    base_url: text("base_url", 2048).meta({
      title: "Address of the books",
      description: "The https address you sign in to ERPNext at, such as https://books.example.com",
    }),
    company: text("company", 200).meta({
      title: "Company",
      description: "The company in ERPNext the records go to, exactly as ERPNext names it",
    }),
    api_key: text("api_key", 200).meta({
      title: "API key",
      description: "The API key of ERPNext's integration user for MGM",
    }),
    api_secret: text("api_secret", 200)
      .optional()
      .meta({ title: "API secret", description: "Leave blank to keep the saved one.", writeOnly: true }),
  },
  { error: bodyError }
);
export const SAVE_CONNECTION_BODY_VERSION = 1;

/**
 * POST /api/organizations/[id]/erpnext/test: test the saved connection. The
 * organization comes from the path; the body is empty.
 */
export const TestConnectionBody = z.strictObject({}, { error: bodyError });
export const TEST_CONNECTION_BODY_VERSION = 1;

/** A name in the books: shape and size only, as the database's check is the rule (20261214120000). */
const bookName = (field: string, title: string, description: string) =>
  text(field, 140).meta({ title, description });

/** An optional name: left out, or blank, for none. */
const optionalBookName = (field: string, title: string, description: string) =>
  text(field, 140).optional().meta({ title, description });

/** The most cost centres one mapping holds (fn_erpnext_save_mapping's bound; change both together). */
export const MAPPING_COST_CENTERS_MAX = 500;
/** The tiers a mapping may name an item for, by position (erpnext_mapping_tier_items' range). */
export const MAPPING_TIERS_MAX = 20;

const TIER_ERROR = `tier must be a whole number from 1 to ${MAPPING_TIERS_MAX}.`;

/**
 * PUT /api/organizations/[id]/erpnext/mapping: save the organization's
 * account mapping, whole. The organization comes from the path.
 *
 * Each name is a record's name in the organization's books, picked from
 * the books' own lists on the setup page; the connection test checks them
 * against the books. `cost_centers` gives each microgrid its cost centre,
 * and `tier_items` a tier its own item by its position in the tariff (1 is
 * the first tier) where it is not the energy item. Both lists are the whole
 * of their kind: an empty list removes every entry. The same body again
 * changes nothing.
 */
export const SaveMappingBody = z.strictObject(
  {
    receivable_account: bookName(
      "receivable_account",
      "Receivable account",
      "The account a bill is owed in: an account of type Receivable of the company"
    ),
    income_account: bookName(
      "income_account",
      "Income account",
      "The account a bill's energy and service charge are income in: an Income account of the company"
    ),
    tax_account: optionalBookName(
      "tax_account",
      "Tax account",
      "The account a bill's tax goes to: a Tax or Chargeable account of the company. Blank for none; a bill with tax is then held"
    ),
    energy_item: bookName(
      "energy_item",
      "Energy item",
      "The item a tier's energy is sold as, unless a tier has its own: a sales item that is not kept in stock, sold in kWh"
    ),
    service_charge_item: optionalBookName(
      "service_charge_item",
      "Service charge item",
      "The item of a bill's service charge: a sales item that is not kept in stock. Blank for none; a bill with a service charge is then held"
    ),
    line_shape: z
      .enum(["quantity", "amount"], { error: "line_shape must be quantity or amount." })
      .meta({
        title: "Tier lines",
        description:
          "quantity: each tier's kWh at its rate, and a bill whose books' total then differs is held; amount: each tier's amount as MGM calculated it, the kWh in its description",
      }),
    customer_group: optionalBookName(
      "customer_group",
      "Customer group",
      "The group of the customers MGM creates: a customer group that is not a group of groups. Blank for the books' default"
    ),
    territory: optionalBookName(
      "territory",
      "Territory",
      "The territory of the customers MGM creates: one that is not a group. Blank for the books' default"
    ),
    customer_contact: z
      .boolean({ error: "customer_contact must be true or false." })
      .optional()
      .meta({
        title: "Send contact details",
        description: "Whether a customer's email and phone go to the books with their name. Off unless turned on",
      }),
    cost_centers: z
      .array(
        z.strictObject(
          {
            microgrid_id: z.guid({ error: "microgrid_id must be a microgrid's id." }).meta({ title: "Microgrid" }),
            cost_center: bookName("cost_center", "Cost centre", "A cost centre of the company that is not a group"),
          },
          { error: bodyError }
        ),
        { error: `cost_centers must be a list of at most ${MAPPING_COST_CENTERS_MAX} microgrids and their cost centres.` }
      )
      .max(MAPPING_COST_CENTERS_MAX, {
        error: `cost_centers must be a list of at most ${MAPPING_COST_CENTERS_MAX} microgrids and their cost centres.`,
      })
      .meta({
        title: "Cost centres",
        description: "Each microgrid's cost centre, one each. A bill on a microgrid with none is held",
      }),
    tier_items: z
      .array(
        z.strictObject(
          {
            tier: z
              .number({ error: TIER_ERROR })
              .int({ error: TIER_ERROR })
              .min(1, { error: TIER_ERROR })
              .max(MAPPING_TIERS_MAX, { error: TIER_ERROR })
              .meta({ title: "Tier", description: "Its position in the tariff: 1 is the first tier" }),
            item: bookName("item", "Item", "A sales item that is not kept in stock, sold in kWh"),
          },
          { error: bodyError }
        ),
        { error: `tier_items must be a list of at most ${MAPPING_TIERS_MAX} tiers and their items.` }
      )
      .max(MAPPING_TIERS_MAX, { error: `tier_items must be a list of at most ${MAPPING_TIERS_MAX} tiers and their items.` })
      .meta({
        title: "Tier items",
        description: "A tier's own item, where it is not the energy item. Adding or removing a tier moves which item a later tier takes",
      }),
  },
  { error: bodyError }
);
export const SAVE_MAPPING_BODY_VERSION = 1;

const CUTOVER_ERROR = "cutover_date must be a calendar day, YYYY-MM-DD.";

/**
 * PUT /api/organizations/[id]/erpnext/selection: what MGM records in the
 * organization's books, whole. The organization comes from the path.
 *
 * `cutover_date` left out means none: the form leaves a blank date out, and
 * saving without one clears a saved date, which is refused while invoices
 * are on (fn_erpnext_save_selection, 20261214100000). The same body again
 * changes nothing.
 */
export const SaveSelectionBody = z.strictObject(
  {
    customers_mode: z.enum(["off", "on"], { error: "customers_mode must be off or on." }).meta({
      title: "Customers",
      description: "on: MGM records the tenants of bills issued since the cut-over date as customers in ERPNext. Needs a cut-over date",
    }),
    invoices_mode: z.enum(["off", "draft"], { error: "invoices_mode must be off or draft." }).meta({
      title: "Invoices",
      description:
        "draft: MGM records each bill issued since the cut-over date as a draft sales invoice, which a person submits in ERPNext. Needs customers on, a cut-over date and a saved mapping",
    }),
    cutover_date: z.iso
      .date({ error: CUTOVER_ERROR })
      .refine(isCalendarDateKey, { error: CUTOVER_ERROR })
      .optional()
      .meta({
        title: "Cut-over date",
        description:
          "Bills issued on or after this day are recorded; none before it. Needed while customers or invoices are on; blank only with both off",
      }),
  },
  { error: bodyError }
);
export const SAVE_SELECTION_BODY_VERSION = 1;

/**
 * POST /api/organizations/[id]/erpnext/postings/[postingId]/retry: move a
 * posting that needs attention back to the job. The organization and the
 * posting come from the path; the body is empty.
 */
export const RetryPostingBody = z.strictObject({}, { error: bodyError });
export const RETRY_POSTING_BODY_VERSION = 1;

export type SaveConnectionInput = z.infer<typeof SaveConnectionBody>;
export type SaveSelectionInput = z.infer<typeof SaveSelectionBody>;
export type SaveMappingInput = z.infer<typeof SaveMappingBody>;
