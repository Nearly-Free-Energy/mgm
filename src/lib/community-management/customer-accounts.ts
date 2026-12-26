/**
 * customer-accounts.ts — community management's contract for a system that
 * keeps a customer record for a tenant somewhere else (RFC #494 § 3.2).
 *
 * A customer account is the part of a tenant an invoice needs: who the
 * customer is, what kind, and their tax number. It names no table and no
 * accounting system, so a plugin that records customers in an organization's
 * books reads this and nothing else of community management's.
 *
 * It is deliberately small (RFC #494 § 14 amendment 3). A unit label, an
 * address and the staff's notes are tenant details the books do not need in
 * order to invoice, and they are not here. The email address and phone
 * number are here only when the reader is asked for them, which a recorder
 * does only where the organization has turned that on.
 *
 * This module is pure: it maps rows it is given. The reads are in
 * ./infrastructure/customer-account-reader.ts.
 */

export type CustomerAccount = {
  /** The tenant's id: stable, and the key a recorder keeps its own record under. */
  tenantId: string;
  microgridId: string;
  name: string;
  customerType: "residential" | "commercial";
  /** The tenant's tax identification number, as the organization wrote it; null when it has none. */
  taxId: string | null;
  /** Present only when the reader was asked for contact details. */
  contact?: { email: string | null; phone: string | null };
};

export type CustomerAccountSource = {
  id: string;
  microgrid_id: string;
  display_name: string;
  customer_type: string | null;
  tax_id: string | null;
  primary_email?: string | null;
  primary_phone?: string | null;
};

export function toCustomerAccount(source: CustomerAccountSource, withContact: boolean): CustomerAccount {
  const account: CustomerAccount = {
    tenantId: source.id,
    microgridId: source.microgrid_id,
    name: source.display_name,
    customerType: source.customer_type === "commercial" ? "commercial" : "residential",
    taxId: source.tax_id?.trim() || null,
  };
  if (withContact) {
    account.contact = { email: source.primary_email ?? null, phone: source.primary_phone ?? null };
  }
  return account;
}

export interface CustomerAccountReader {
  /**
   * The accounts of the named tenants, if they are the organization's.
   * `withContact` adds each tenant's email address and phone number.
   */
  get(tenantIds: readonly string[], options?: { withContact?: boolean }): Promise<CustomerAccount[]>;
}
