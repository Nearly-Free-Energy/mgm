/**
 * What the ERPNext capability answers for the gate and for a refusal of the
 * database's functions (20261214100000 header item 4, 20261214110000,
 * 20261214120000).
 *
 * The functions raise with DETAIL the code. PostgREST returns it as the
 * error's `details` and puts its own HTTP status on the answer (500 for
 * SQLSTATE class 55, `erpnext_disabled`), so the capability maps by the
 * DETAIL and never by that status: each known code gets a typed answer
 * here. An error with no known DETAIL is `erpnext_unavailable`.
 *
 * These are MGM's own refusals. What the books answer is ./errors.ts, a
 * closed list of its own, never mixed with these.
 *
 * Pure: no clock, no database, no server-only import.
 */

export type ErpnextResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 409 | 500 | 503;
      code: string;
      message: string;
      field?: string;
    };

export type ErpnextFailure = Extract<ErpnextResult<never>, { ok: false }>;

export function erpnextFailure(error: Omit<ErpnextFailure, "ok">): ErpnextFailure {
  return { ok: false, ...error };
}

/**
 * The gate's copy for a disabled ERPNext plugin (DISABLED_MESSAGES in
 * src/lib/runtime/disabled-messages.ts): compose-fail-closed.test.ts compares
 * the composer's refusal with the gate's, so change both together.
 */
export const ERPNEXT_DISABLED_MESSAGE =
  "The ERPNext plugin is turned off for this organization. An organization manager turns it on in Settings → Plugins; the connection and the record of what was posted are preserved.";

/** The gate's 503 wording, with the catalog's display name (MgmGate.check). */
export const ERPNEXT_GATE_UNAVAILABLE_MESSAGE = "Could not verify whether ERPNext is enabled. Retry the request.";

export function erpnextDisabled(): ErpnextFailure {
  return erpnextFailure({ status: 409, code: "erpnext_disabled", message: ERPNEXT_DISABLED_MESSAGE });
}

export function erpnextGateUnavailable(): ErpnextFailure {
  return erpnextFailure({ status: 503, code: "erpnext_gate_unavailable", message: ERPNEXT_GATE_UNAVAILABLE_MESSAGE });
}

/**
 * A connection test that stopped on something MGM did not expect: the
 * service client could not be made, or a step threw something that is not
 * the books' closed error (ErpnextError) or a database refusal. The
 * capability logs only the error's name, as composeErpnext does, and
 * answers this fixed text. It does not say whether anything was recorded:
 * a record whose answer was lost may have been made.
 */
export const ERPNEXT_TEST_UNAVAILABLE_MESSAGE = "Could not finish testing the ERPNext connection. Retry the request.";

export function erpnextTestUnavailable(): ErpnextFailure {
  return erpnextFailure({ status: 503, code: "erpnext_test_unavailable", message: ERPNEXT_TEST_UNAVAILABLE_MESSAGE });
}

/** A database error as the capability reads it; `details` is the DETAIL the function raised. */
export type ErpnextDatabaseError = { code?: string; details?: string | null; message: string };

/**
 * Every DETAIL code the ERPNext functions raise with. If a migration adds a
 * code, add it here: refusals.test.ts reads the codes the ERPNext migrations
 * raise and fails while one is missing.
 */
export const ERPNEXT_REFUSALS: Readonly<Record<string, Omit<ErpnextFailure, "ok" | "code">>> = {
  erpnext_unauthenticated: { status: 401, message: "Authentication required." },
  erpnext_forbidden: { status: 403, message: "Not authorized to act on this organization." },
  erpnext_disabled: { status: 409, message: ERPNEXT_DISABLED_MESSAGE },
  erpnext_invalid_base_url: {
    status: 400,
    message: "Enter the books' https address, with no user name, query or fragment.",
    field: "base_url",
  },
  erpnext_invalid_company: { status: 400, message: "Enter the company's name, 1 to 140 characters.", field: "company" },
  erpnext_invalid_api_key: {
    status: 400,
    message: "The API key is 1 to 200 letters, digits, hyphens or underscores.",
    field: "api_key",
  },
  erpnext_invalid_api_secret: {
    status: 400,
    message: "The API secret is 1 to 200 letters, digits, hyphens or underscores.",
    field: "api_secret",
  },
  erpnext_secret_required: { status: 400, message: "Enter the API secret for this address.", field: "api_secret" },
  erpnext_connection_in_use: {
    status: 409,
    message: "Documents were recorded in these books, so the address and the company cannot change.",
  },
  erpnext_invalid_selection: { status: 400, message: "Customers are off or on, and invoices off or draft." },
  erpnext_not_connected: { status: 409, message: "Save the ERPNext connection first." },
  erpnext_not_verified: { status: 409, message: "Test the ERPNext connection first." },
  erpnext_invoices_need_customers: {
    status: 400,
    message: "Recording invoices needs customers recorded too.",
    field: "customers_mode",
  },
  erpnext_cutover_required: {
    status: 400,
    message: "Recording customers or invoices needs the day it starts from.",
    field: "cutover_date",
  },
  erpnext_connection_changed: {
    status: 409,
    message: "The ERPNext connection changed while it was being tested. Test it again.",
  },
  erpnext_mapping_required: { status: 409, message: "Save the ERPNext account mapping first." },
  // No request reaches it: no API role writes the history (20261214120000).
  erpnext_mapping_history_append_only: { status: 409, message: "The ERPNext mapping's history is not changed." },
  // The mapping's (20261214120000). A name is one in the books: 1 to 140
  // characters with no control character; whether the books hold it is the
  // connection test's to say.
  erpnext_invalid_receivable_account: {
    status: 400,
    message: "Enter the receivable account's name, 1 to 140 characters.",
    field: "receivable_account",
  },
  erpnext_invalid_income_account: {
    status: 400,
    message: "Enter the income account's name, 1 to 140 characters.",
    field: "income_account",
  },
  erpnext_invalid_tax_account: {
    status: 400,
    message: "The tax account's name is 1 to 140 characters, or blank for none.",
    field: "tax_account",
  },
  erpnext_invalid_energy_item: {
    status: 400,
    message: "Enter the energy item's name, 1 to 140 characters.",
    field: "energy_item",
  },
  erpnext_invalid_service_charge_item: {
    status: 400,
    message: "The service charge item's name is 1 to 140 characters, or blank for none.",
    field: "service_charge_item",
  },
  erpnext_invalid_customer_group: {
    status: 400,
    message: "The customer group's name is 1 to 140 characters, or blank for the books' default.",
    field: "customer_group",
  },
  erpnext_invalid_territory: {
    status: 400,
    message: "The territory's name is 1 to 140 characters, or blank for the books' default.",
    field: "territory",
  },
  erpnext_invalid_line_shape: {
    status: 400,
    message: "A tier's line is written by quantity or by amount.",
    field: "line_shape",
  },
  erpnext_invalid_cost_centers: {
    status: 400,
    message: "Give each microgrid at most one cost centre, 1 to 140 characters, for at most 500 microgrids.",
    field: "cost_centers",
  },
  erpnext_microgrid_not_in_org: {
    status: 400,
    message: "A cost centre names a microgrid that is not one of this organization's.",
    field: "cost_centers",
  },
  erpnext_invalid_tier_items: {
    status: 400,
    message: "Give each tier, 1 to 20, at most one item, 1 to 140 characters.",
    field: "tier_items",
  },
  // A person's retry of a posting (20261215110000).
  erpnext_retry_arguments: { status: 400, message: "Name the posting to retry.", field: "postingId" },
  erpnext_retry_not_found: { status: 404, message: "This posting could not be found in this organization." },
  erpnext_retry_not_offered: {
    status: 409,
    message: "Only a posting that is blocked or failed is retried. This one is waiting, held, recorded or has nothing to charge.",
  },
  erpnext_retry_customer_first: {
    status: 409,
    message: "This invoice waits for its customer. Retry the customer; the invoice goes on by itself once the customer is recorded.",
  },
  erpnext_retry_before_cutover: {
    status: 409,
    message:
      "Its bill is before the cut-over date, so a retry would only skip it again. Move the cut-over to or before the bill's issue date to record it.",
  },
  erpnext_retry_mode_off: {
    status: 409,
    message: "MGM does not record this kind of document now. Turn it on under What MGM records first.",
  },
  erpnext_retry_other_books: {
    status: 409,
    message:
      "MGM may have created this document in the books the connection named before. Point the connection back to those books to retry it.",
  },
};

export function erpnextRefusal(error: ErpnextDatabaseError): ErpnextFailure {
  const detail = error.details ?? "";
  const known = ERPNEXT_REFUSALS[detail];
  if (known) return erpnextFailure({ code: detail, ...known });
  return erpnextFailure({
    status: 503,
    code: "erpnext_unavailable",
    message: "Could not reach ERPNext's records in MGM. Retry the request.",
  });
}
