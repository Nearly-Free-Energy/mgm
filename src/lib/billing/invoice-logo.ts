/**
 * The file POST /api/communities/[id]/invoice-logo takes: one image in the
 * multipart field `file`, PNG, JPEG or SVG, up to 2 MB. The route checks the
 * file against this, and the billing.upload-invoice-logo action declares it
 * as its file (FileInput, ADR-006 decision 12), so the host checks the same
 * before it sends. The invoice-logos bucket caps an object at 2 MiB too
 * (migration 00035); if that cap changes, change maxBytes with it.
 *
 * Client-safe: a type import and constants.
 */
import type { FileInput } from "@/lib/gui/contract";

/** The media types the route accepts. INVOICE_LOGO_FILE.accept is this list. */
export const INVOICE_LOGO_TYPES = ["image/png", "image/jpeg", "image/svg+xml"] as const;
export type InvoiceLogoType = (typeof INVOICE_LOGO_TYPES)[number];

/**
 * The extension a stored object of each accepted type gets. Typed by
 * INVOICE_LOGO_TYPES, so tsc refuses an accepted type without one, and the
 * route never names an object `.undefined`.
 */
export const INVOICE_LOGO_EXTENSIONS: Readonly<Record<InvoiceLogoType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/svg+xml": "svg",
};

/** Whether `type` is one the route accepts, narrowing it for INVOICE_LOGO_EXTENSIONS. */
export function isInvoiceLogoType(type: string): type is InvoiceLogoType {
  return (INVOICE_LOGO_TYPES as readonly string[]).includes(type);
}

export const INVOICE_LOGO_FILE: FileInput = {
  field: "file",
  label: "Logo image",
  accept: [...INVOICE_LOGO_TYPES],
  maxBytes: 2 * 1024 * 1024,
};
