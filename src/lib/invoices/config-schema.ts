/**
 * config-schema.ts — Zod validators for the per-community invoice JSONB.
 *
 * Defines the shape of `communities.invoice_config`. Reused by:
 *   - PDF2's PATCH /api/communities/[id]/invoice-config route (input validation
 *     before persisting).
 *   - PDF1b's renderer (defense-in-depth: corrupt JSONB won't 500 the renderer).
 *   - The `parseInvoicePrefix` validator pairs with the `communities.invoice_prefix`
 *     column CHECK in 00033 — same regex on both sides.
 *
 * Exports:
 *   - parseInvoiceConfig(input)  → InvoiceConfig (throws on invalid input)
 *   - parseInvoicePrefix(input)  → string       (throws on invalid input)
 *   - parseInvoiceUpdate(input)  → { invoice_prefix, invoice_config }
 *
 * Validation choices documented at field site. Cross-field rule for tax
 * (R1 reversed in R5): `tax.show_section === false OR tax.rate_pct > 0`. You
 * cannot have "show: true with rate 0" (renders nonsense); the inverse
 * "show: false, rate: 0" is fine.
 */

import { z } from "zod";

/**
 * In the browser (the invoice page's form imports this module), build the
 * schemas below without Zod's compiled parsers. Zod compiles an object
 * schema with `new Function` unless `jitless` is set, and first probes for
 * it with `Function("")` when the schema is built. The pages' content
 * security policy has no 'unsafe-eval' (src/lib/mgm/content-security-policy.ts),
 * so the probe is a violation the browser smoke fails on (e2e/checks.ts);
 * Zod would fall back to its plain parser anyway. Set here rather than in a
 * start-up file, because importing Zod there adds it to every page's first
 * load (scripts/budgets/limits.json). Servers keep the compiled parsers.
 * This is the only module the browser loads Zod through; a client component
 * that reaches Zod another way needs the same setting first. If the policy
 * gains 'unsafe-eval', or Zod stops probing, this can go.
 */
if (typeof window !== "undefined") z.config({ jitless: true });

// ── Field validators ─────────────────────────────────────────────────────────

/**
 * Invoice-prefix regex. Same source-of-truth as the `invoice_prefix` column
 * CHECK in supabase/migrations/00033_pdf_invoices_schema.sql AND the
 * `formatInvoiceNumber` helper. A divergence between the three is a defect.
 */
export const INVOICE_PREFIX_RE = /^[A-Z0-9]{2,8}$/;

/** Hex color in `#RRGGBB` form (case-insensitive on the digits). */
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const HexColor = z.string().regex(HEX_COLOR_RE, {
  message: "must be a 7-character hex color (e.g. #163a5f)",
});

/**
 * Format-only email validator; rejects whitespace, requires `@` and `.`. Used
 * by `seller.contact_email` (community invoice config). Deliverability is
 * verified out-of-band, never at this boundary. Do NOT tighten to RFC 5322 —
 * the format-only intent is deliberate.
 */
const EmailFormat = z.string().regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, {
  message: "must look like an email address (no whitespace, contains @ and .)",
});

/**
 * Each section's object: z.object, which drops keys it does not know, or
 * z.strictObject, which refuses them. Both parse to the same output type.
 */
type SectionObject = <T extends z.ZodRawShape>(shape: T) => z.ZodObject<T>;
const dropping: SectionObject = (shape) => z.object(shape);
const refusing: SectionObject = (shape) =>
  z.strictObject(shape) as unknown as z.ZodObject<typeof shape>;

/** invoice_config, with each section built by `object`. */
function invoiceConfigSchema(object: SectionObject) {
  const TaxId = object({
    label: z.string().min(1).max(20),
    value: z.string().min(1).max(64),
  });

  // ── Sub-objects ──────────────────────────────────────────────────────────────

  /**
   * `seller` block. When the key is PRESENT, `legal_name` is required. When the
   * key is ABSENT entirely (the default `'{}'` shape post-migration), the
   * validator passes; PDF1b's renderer falls back to `organization.name` for
   * the legal name display.
   */
  const Seller = object({
    legal_name: z.string().min(1).max(200),
    trade_name: z.string().max(200).optional(),
    tax_ids: z.array(TaxId).max(4).optional(),
    address_lines: z.array(z.string().max(200)).max(6).optional(),
    contact_email: EmailFormat.optional(),
    contact_phone: z.string().max(40).optional(),
  });

  const Branding = object({
    logo_storage_path: z.string().max(500).nullable().optional(),
    tagline: z.string().max(200).optional(),
    primary_color: HexColor.optional(),
    accent_color: HexColor.optional(),
    whatsapp_number: z.string().max(40).nullable().optional(),
    document_title: z.string().max(40).optional(),
  }).optional();

  const Payment = object({
    due_days_after_issue: z
      .number()
      .int({ message: "must be an integer" })
      .min(1)
      .max(60),
  }).optional();

  /**
   * `tax` block. Cross-field rule: `tax.show_section === false OR tax.rate_pct > 0`.
   *
   *   - show: true,  rate > 0   → OK (the canonical "show VAT" case)
   *   - show: true,  rate === 0 → REJECTED (renders nonsense)
   *   - show: false, rate === 0 → OK (no VAT, hidden)
   *   - show: false, rate > 0   → OK (configured but hidden — admin's choice)
   */
  const Tax = object({
    show_section: z.boolean().optional(),
    category_label: z.string().max(40).optional(),
    rate_pct: z
      .number()
      .int({ message: "must be an integer" })
      .min(0)
      .max(30)
      .optional(),
  })
    .refine((t) => t.show_section === false || (t.rate_pct ?? 0) > 0, {
      message:
        "tax.show_section can only be true when tax.rate_pct > 0 (cannot show a 0% VAT section)",
      path: ["rate_pct"],
    })
    .optional();

  const Notices = object({
    vat_text: z.string().max(1000).nullable().optional(),
    payment_instructions_text: z.string().max(1000).nullable().optional(),
    signature_disclaimer: z.string().max(500).nullable().optional(),
  }).optional();

  // ── Top-level invoice_config ─────────────────────────────────────────────────

  return z
    .object({
      seller: Seller.optional(),
      branding: Branding,
      payment: Payment,
      tax: Tax,
      notices: Notices,
    })
    .strict();
}

/**
 * The stored shape: unknown keys at the top level are refused, and unknown
 * keys inside a section are dropped. The renderer and the invoice preview
 * parse with it.
 */
export const InvoiceConfigSchema = invoiceConfigSchema(dropping);

/**
 * The same shape with unknown keys refused inside each section too (#310):
 * what saving the settings takes (SaveInvoiceSettingsBody in
 * src/lib/billing/schemas.ts), so a catalog client is told about a key
 * instead of losing it. Its output is InvoiceConfig, as the other's is.
 */
export const StrictInvoiceConfigSchema = invoiceConfigSchema(refusing);

export type InvoiceConfig = z.infer<typeof InvoiceConfigSchema>;

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Validate `invoice_config` JSONB. Throws `z.ZodError` on invalid input.
 *
 * Empty object `{}` is valid (the column default). When the `seller` key is
 * present, `legal_name` is required.
 */
export function parseInvoiceConfig(input: unknown): InvoiceConfig {
  return InvoiceConfigSchema.parse(input);
}

/**
 * Validate an invoice prefix. Throws `z.ZodError` on invalid input.
 *
 * Same regex as the `communities.invoice_prefix` column CHECK in 00033.
 * Surfacing the validator client-side lets PDF2's PATCH route 400 with a
 * field-level error before round-tripping to Postgres CHECK.
 */
export function parseInvoicePrefix(input: unknown): string {
  const result = z
    .string()
    .regex(INVOICE_PREFIX_RE, {
      message:
        "Invoice prefix must be 2-8 uppercase letters or digits (e.g. NFE, ACME01).",
    })
    .parse(input);
  return result;
}

/**
 * Combined validator for PDF2's PATCH body. PDF2 imports this so the route
 * has a single import covering both fields.
 */
export const InvoiceUpdateSchema = z
  .object({
    invoice_prefix: z.string().regex(INVOICE_PREFIX_RE, {
      message:
        "Invoice prefix must be 2-8 uppercase letters or digits (e.g. NFE, ACME01).",
    }),
    invoice_config: InvoiceConfigSchema,
  })
  .strict();

export type InvoiceUpdate = z.infer<typeof InvoiceUpdateSchema>;

export function parseInvoiceUpdate(input: unknown): InvoiceUpdate {
  return InvoiceUpdateSchema.parse(input);
}
