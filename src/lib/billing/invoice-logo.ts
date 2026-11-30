/**
 * The file POST /api/communities/[id]/invoice-logo takes: one image in the
 * multipart field `file`, PNG or JPEG, up to 2 MB. The route reads the type
 * from the file's first bytes (invoiceLogoTypeOf), never from the type the
 * sender declares, and stores the object under the extension and content
 * type of what it read. The billing.upload-invoice-logo action declares
 * INVOICE_LOGO_FILE as its file (FileInput, ADR-006 decision 12), so the
 * host checks the declared type and the size before it sends; the route
 * stays the authority. The invoice-logos bucket takes the same two types
 * (migration 20261129120000) and caps an object at 2 MiB (migration 00035);
 * if either changes, change this with it, and fn_set_invoice_logo's path
 * pattern for a new type.
 *
 * Client-safe: a type import, constants and pure functions.
 */
import type { FileInput } from "@/lib/gui/contract";

/** The media types the route accepts. INVOICE_LOGO_FILE.accept is this list. */
export const INVOICE_LOGO_TYPES = ["image/png", "image/jpeg"] as const;
export type InvoiceLogoType = (typeof INVOICE_LOGO_TYPES)[number];

/**
 * The extension a stored object of each accepted type gets. Typed by
 * INVOICE_LOGO_TYPES, so tsc refuses an accepted type without one, and the
 * route never names an object `.undefined`.
 */
export const INVOICE_LOGO_EXTENSIONS: Readonly<Record<InvoiceLogoType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
};

/** The first bytes of a file of each accepted type. */
const SIGNATURES: Readonly<Record<InvoiceLogoType, readonly number[]>> = {
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/jpeg": [0xff, 0xd8, 0xff],
};

/**
 * The accepted type `bytes` begin as, or null when they begin as neither:
 * the type the route stores an upload as, whatever type it was declared as.
 */
export function invoiceLogoTypeOf(bytes: Uint8Array): InvoiceLogoType | null {
  for (const type of INVOICE_LOGO_TYPES) {
    const signature = SIGNATURES[type];
    if (bytes.length >= signature.length && signature.every((b, i) => bytes[i] === b)) return type;
  }
  return null;
}

export const INVOICE_LOGO_FILE: FileInput = {
  field: "file",
  label: "Logo image",
  accept: [...INVOICE_LOGO_TYPES],
  maxBytes: 2 * 1024 * 1024,
};

/**
 * Whether a stored logo path names a file in the community's own folder of
 * the invoice-logos bucket: `{communityId}/{file}`, one file name with no
 * folder of its own. Every reader that reads a logo with the service role
 * (the invoice PDF, the invoice preview, the settings page's thumbnail, the
 * payment callback page) reads only a path this accepts, and
 * trg_communities_invoice_logo_path (migration 20261129120000) refuses to
 * store any other non-blank path. The upload route stores every logo this
 * way, under fn_set_invoice_logo's stricter pattern; earlier uploads were
 * named `{communityId}/{time}-{uuid}.{ext}`, which this accepts too. If the
 * route ever stores logos elsewhere, change this and the trigger with it,
 * or invoices show no logo.
 */
export function logoInCommunity(path: string, communityId: string): boolean {
  const prefix = `${communityId}/`;
  if (!communityId || !path.startsWith(prefix)) return false;
  const file = path.slice(prefix.length);
  return file !== "" && file !== "." && file !== ".." && !/[/\\]/.test(file);
}
