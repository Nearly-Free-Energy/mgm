/**
 * source-id.ts — the key MGM gives each document it creates in the books
 * (RFC #494 § 5.3).
 *
 * Frappe's REST API takes no idempotency key, so every document carries a
 * unique custom field, `mgm_source_id`, and a posting is made by looking for
 * that value first. The value names the organization, the kind of document
 * and MGM's own record: `mgm:<organization id>:<kind>:<record id>`. The
 * organization's id stands where the RFC wrote "installation id": MGM has no
 * installation id, an organization's id is unique across installations, and
 * one set of books belongs to one organization's connection. If MGM gains an
 * installation id, the organization's still makes the value unique, so
 * nothing here needs to change.
 */

export const SOURCE_ID_FIELD = "mgm_source_id";
export const INVOICE_NUMBER_FIELD = "mgm_invoice_number";

/**
 * The naming series reserved for the sales invoices MGM records (§ 14
 * amendment 5), one series for every organization: the books' accountant
 * adds it to Sales Invoice's series once, with the custom fields, and the
 * connection test checks that it is there. Frappe expands `.YYYY.` to the
 * year and appends a counter. docs/plugins/erpnext.md tells the accountant
 * this value; change both together.
 */
export const MGM_INVOICE_SERIES = "MGM-.YYYY.-";

/** The kinds of document MGM records, as `erpnext_postings.kind` names them. */
export type PostingKind = "customer" | "sales_invoice";

/** The doctype each kind is recorded as. */
export const DOCTYPE_OF: Record<PostingKind, string> = {
  customer: "Customer",
  sales_invoice: "Sales Invoice",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function sourceId(organizationId: string, kind: PostingKind, recordId: string): string {
  if (!UUID.test(organizationId) || !UUID.test(recordId)) {
    throw new Error("A source id is made from two lower-case UUIDs.");
  }
  return `mgm:${organizationId}:${kind}:${recordId}`;
}
