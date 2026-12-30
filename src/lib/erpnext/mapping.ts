/**
 * mapping.ts — what a tenant and an issued invoice look like in an
 * organization's ERPNext (RFC #494 § 7, § 14 amendments 2, 3 and 5).
 *
 * This module is pure. It reads billing's issued invoice and community
 * management's customer account (the two contracts, § 3.2) and an
 * organization's mapping, and returns the fields of a draft, or a closed
 * code saying why it cannot. It makes no call and reads no table.
 *
 * The total is the invariant (§ 7.1). MGM rounds each line, the net and the
 * tax to the currency's unit; the books work a row's amount out again from
 * its quantity and rate. So a draft is never trusted because it was built
 * here: `totalsAgree` compares what the books made of it with the bill's
 * stored figures, and only a draft that agrees is submitted (§ 5.3).
 */

import type { IssuedInvoice } from "@/lib/billing/issued-invoices";
import type { CustomerAccount } from "@/lib/community-management/customer-accounts";
import type { ErpnextDoc } from "./client";
import { INVOICE_NUMBER_FIELD, MGM_INVOICE_SERIES, SOURCE_ID_FIELD } from "./source-id";

/**
 * How a tier's line is written (§ 7.1, decision 6):
 *   - `quantity`: the kWh as quantity and the tariff's rate, so the books
 *     hold the energy sold; the books work the amount out again, and a
 *     draft whose totals then differ is blocked, never submitted;
 *   - `amount`: quantity 1 and MGM's stored amount as the rate, which always
 *     agrees; the kWh and the rate are in the row's description only.
 */
export type LineShape = "quantity" | "amount";

/**
 * An organization's mapping as MGM stores it (erpnext_mappings and its two
 * lists, migration 20261214120000): names of records in its own books,
 * which an organization manager picks from the books' own lists and the
 * connection test checks against them (./mapping-check.ts).
 */
export type StoredMapping = {
  /** Counts changes; a posting records the version it was made with. */
  version: number;
  receivableAccount: string;
  incomeAccount: string;
  /** Null for an organization with no tax account; a bill with tax is then held. */
  taxAccount: string | null;
  /** The item a tier's energy is sold as, unless `tierItems` names another for the tier. */
  energyItem: string;
  /** Null for none; a bill with a service charge is then held. */
  serviceChargeItem: string | null;
  lineShape: LineShape;
  /** For a customer MGM creates; the books' own defaults apply when null. */
  customerGroup: string | null;
  territory: string | null;
  /** Whether a customer's email and phone go to the books (§ 14 amendment 3). */
  customerContact: boolean;
  /** The cost centre of each microgrid, by microgrid id. */
  costCenters: Readonly<Record<string, string>>;
  /**
   * The item of a tier, by its position in the tariff (1 is the first),
   * where it is not the energy item. By position, not label: a tier has no
   * id and its label is optional and not unique (IssuedInvoiceLine.tier).
   */
  tierItems: Readonly<Record<number, string>>;
};

/** An organization's mapping, with what the connection and the books add to it. */
export type ErpnextMapping = StoredMapping & {
  /** The company, and its currency as the books state it (./mapping-check.ts). */
  company: string;
  companyCurrency: string;
  /** The naming series reserved for MGM's invoices (§ 14 amendment 5). */
  invoiceNamingSeries: string;
};

/**
 * The mapping a posting is made with: the stored one, the connection's
 * company, the company's currency as checkMapping read it from the books,
 * and MGM's naming series.
 */
export function toErpnextMapping(stored: StoredMapping, company: string, companyCurrency: string): ErpnextMapping {
  return { ...stored, company, companyCurrency, invoiceNamingSeries: MGM_INVOICE_SERIES };
}

export type MappingRefusal =
  | "invoice_not_ready"
  | "currency_mismatch"
  | "cost_center_unmapped"
  // A bill with tax, or a service charge, where the mapping names no
  // account, or item, for it: held, never posted without it.
  | "tax_account_unmapped"
  | "service_charge_item_unmapped"
  | "tier_rate_unknown"
  // A bill with nothing to charge (no usage, no service charge). The books
  // refuse a Sales Invoice with no items, and there is nothing to record,
  // so the job settles such a bill as skipped, not as needing attention.
  | "invoice_empty";

export type Mapped<T> = { ok: true; fields: T } | { ok: false; code: MappingRefusal };

type Fields = Record<string, unknown>;

/** The fields of the customer MGM creates for a tenant. */
export function customerFields(account: CustomerAccount, mapping: ErpnextMapping, source: string): Fields {
  const fields: Fields = {
    doctype: "Customer",
    customer_name: account.name,
    customer_type: account.customerType === "commercial" ? "Company" : "Individual",
    [SOURCE_ID_FIELD]: source,
  };
  if (account.taxId) fields.tax_id = account.taxId;
  if (mapping.customerGroup) fields.customer_group = mapping.customerGroup;
  if (mapping.territory) fields.territory = mapping.territory;
  // Only where the organization turned contact details on in its mapping
  // (§ 14 amendment 3). The reader leaves them out unless asked
  // (`withContact`), and they are left out here too whatever it read.
  if (mapping.customerContact && account.contact?.email) fields.email_id = account.contact.email;
  if (mapping.customerContact && account.contact?.phone) fields.mobile_no = account.contact.phone;
  return fields;
}

/**
 * The fields to change on a customer already in the books, or null for
 * none. MGM updates a customer only when it created it, which is when the
 * customer carries this tenant's source id (§ 14 amendment 2): a customer
 * staff linked a tenant to is never written. The integration user's role
 * cannot tell the two apart, so this function is the rule; if a caller
 * updates a customer without asking it, the rule no longer holds.
 */
export function customerUpdate(existing: ErpnextDoc, account: CustomerAccount, source: string): Fields | null {
  if (existing[SOURCE_ID_FIELD] !== source) return null;
  const wanted: Fields = {
    customer_name: account.name,
    customer_type: account.customerType === "commercial" ? "Company" : "Individual",
    tax_id: account.taxId ?? "",
  };
  const changed: Fields = {};
  for (const [key, value] of Object.entries(wanted)) {
    if ((existing[key] ?? "") !== value) changed[key] = value;
  }
  return Object.keys(changed).length === 0 ? null : changed;
}

export type SalesInvoiceInput = {
  invoice: IssuedInvoice;
  mapping: ErpnextMapping;
  /** The name, in the books, of the customer the bill's tenant is recorded as. */
  customer: string;
  source: string;
  /** The bill's page in MGM, for the remarks. */
  billUrl?: string;
};

/** The fields of the draft Sales Invoice for an issued invoice (§ 7.1). */
export function salesInvoiceFields(input: SalesInvoiceInput): Mapped<Fields> {
  const { invoice, mapping } = input;
  if (
    invoice.readiness !== "ready" ||
    invoice.number === null ||
    invoice.issueDate === null ||
    invoice.dueDate === null ||
    invoice.net === null ||
    invoice.tax === null ||
    invoice.serviceCharge === null
  ) {
    return { ok: false, code: "invoice_not_ready" };
  }
  // No exchange rates (§ 7.1): a bill in another currency is not posted.
  if (invoice.currency !== mapping.companyCurrency) return { ok: false, code: "currency_mismatch" };
  const costCenter = mapping.costCenters[invoice.microgridId];
  if (!costCenter) return { ok: false, code: "cost_center_unmapped" };
  const taxAccount = mapping.taxAccount;
  if (invoice.tax !== 0 && !taxAccount) return { ok: false, code: "tax_account_unmapped" };
  const serviceChargeItem = mapping.serviceChargeItem;
  if (invoice.serviceCharge !== 0 && !serviceChargeItem) return { ok: false, code: "service_charge_item_unmapped" };

  const items: Fields[] = [];
  for (const line of invoice.lines) {
    if (line.quantityKwh === 0 && line.amount === 0) continue;
    // The tier's own item where the mapping names one, else the energy
    // item, so no bill is held for a tier the mapping does not name.
    const item = mapping.tierItems[line.tier] ?? mapping.energyItem;
    const label = line.label || `Tier ${line.tier}`;
    const row: Fields = { item_code: item, income_account: mapping.incomeAccount, cost_center: costCenter };
    if (mapping.lineShape === "quantity") {
      if (line.ratePerKwh === null) return { ok: false, code: "tier_rate_unknown" };
      // No unit is sent: the books take the item's own (its sales unit, or
      // its stock unit), which checkMapping holds to kWh for quantity lines
      // (./mapping-check.ts, wrong_unit); if a unit is ever sent, revisit it.
      Object.assign(row, { description: label, qty: line.quantityKwh, rate: line.ratePerKwh });
    } else {
      const rate = line.ratePerKwh === null ? "" : ` at ${line.ratePerKwh} per kWh`;
      Object.assign(row, { description: `${label}: ${line.quantityKwh} kWh${rate}`, qty: 1, rate: line.amount });
    }
    items.push(row);
  }
  if (invoice.serviceCharge !== 0 && serviceChargeItem) {
    items.push({
      item_code: serviceChargeItem,
      income_account: mapping.incomeAccount,
      cost_center: costCenter,
      qty: 1,
      rate: invoice.serviceCharge,
    });
  }

  if (items.length === 0) return { ok: false, code: "invoice_empty" };

  const remarks = [
    `MGM invoice ${invoice.number} for ${invoice.period.startDate} to ${invoice.period.endDate}.`,
    ...(input.billUrl ? [input.billUrl] : []),
  ].join(" ");

  return {
    ok: true,
    fields: {
      doctype: "Sales Invoice",
      naming_series: mapping.invoiceNamingSeries,
      customer: input.customer,
      company: mapping.company,
      currency: invoice.currency,
      conversion_rate: 1,
      // The books would otherwise date the document the day it is created.
      set_posting_time: 1,
      posting_date: invoice.issueDate,
      due_date: invoice.dueDate,
      debit_to: mapping.receivableAccount,
      cost_center: costCenter,
      update_stock: 0,
      disable_rounded_total: 1,
      ignore_pricing_rule: 1,
      items,
      // An actual amount, not a percentage: MGM's stored tax, as it is. The
      // cost centre is set on the row because a tax template's own default
      // is the company's general one.
      taxes:
        invoice.tax === 0 || !taxAccount
          ? []
          : [
              {
                charge_type: "Actual",
                account_head: taxAccount,
                // With no stored rate the row says only "Tax", never a
                // rate of 0% beside an amount that is not zero.
                description: invoice.taxRatePct === null ? "Tax" : `VAT ${invoice.taxRatePct}%`,
                tax_amount: invoice.tax,
                cost_center: costCenter,
              },
            ],
      remarks,
      [SOURCE_ID_FIELD]: input.source,
      [INVOICE_NUMBER_FIELD]: invoice.number,
    },
  };
}

/** A figure in hundredths, so 4216800 and 4216800.0000001 are the same amount. */
function hundredths(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value !== "" ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

/**
 * Whether the books made of a draft exactly the bill MGM holds: the same
 * net, tax and total, in the same currency, under the same source id.
 * Anything else and the draft is not submitted (§ 5.3).
 */
export function totalsAgree(invoice: IssuedInvoice, draft: ErpnextDoc, source: string): boolean {
  if (invoice.net === null || invoice.tax === null) return false;
  return (
    draft[SOURCE_ID_FIELD] === source &&
    draft.currency === invoice.currency &&
    hundredths(draft.net_total) === hundredths(invoice.net) &&
    hundredths(draft.total_taxes_and_charges) === hundredths(invoice.tax) &&
    hundredths(draft.grand_total) === hundredths(invoice.total)
  );
}
