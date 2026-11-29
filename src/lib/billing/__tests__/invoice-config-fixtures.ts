/**
 * Invoice configurations at InvoiceConfigSchema's limits, for the tests of
 * the invoice logo route's compare-and-set (invoice-logo-guard.test.ts and
 * the route's database suite).
 */
import { parseInvoiceConfig } from "@/lib/invoices/config-schema";

/** `n` characters of text that grows most when encoded: spaces, punctuation, multibyte. */
export const heavy = (n: number) => "é, \"á\" & ü; ".repeat(n).slice(0, n);

/** A configuration with every field at the schema's limit. */
export function longestInvoiceConfig(logoPath: string | null = null) {
  return parseInvoiceConfig({
    seller: {
      legal_name: heavy(200),
      trade_name: heavy(200),
      tax_ids: Array.from({ length: 4 }, () => ({ label: heavy(20), value: heavy(64) })),
      address_lines: Array.from({ length: 6 }, () => heavy(200)),
      contact_email: "billing@example.org",
      contact_phone: heavy(40),
    },
    branding: {
      logo_storage_path: logoPath,
      tagline: heavy(200),
      primary_color: "#112233",
      accent_color: "#445566",
      whatsapp_number: heavy(40),
      document_title: heavy(40),
    },
    payment: { due_days_after_issue: 30 },
    tax: { show_section: true, category_label: heavy(40), rate_pct: 18 },
    notices: {
      vat_text: heavy(1000),
      payment_instructions_text: heavy(1000),
      signature_disclaimer: heavy(500),
    },
  });
}
