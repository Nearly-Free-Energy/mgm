/**
 * The file POST /api/communities/[id]/invoice-logo takes: one image in the
 * multipart field `file`, PNG, JPEG or SVG, up to 2 MB. The route checks the
 * file against this, and the billing.upload-invoice-logo action declares it
 * as its file (FileInput, ADR-006 decision 12), so the host checks the same
 * before it sends. The invoice-logos bucket caps an object at 2 MiB too
 * (migration 00035); if that cap changes, change maxBytes with it.
 *
 * Client-safe: a type import and a constant.
 */
import type { FileInput } from "@/lib/gui/contract";

/**
 * Each accepted media type and the extension its stored object gets. The
 * accepted types are this map's keys, so a type cannot be accepted without
 * an extension.
 */
export const INVOICE_LOGO_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/svg+xml": "svg",
};

export const INVOICE_LOGO_FILE: FileInput = {
  field: "file",
  label: "Logo image",
  accept: Object.keys(INVOICE_LOGO_EXTENSIONS),
  maxBytes: 2 * 1024 * 1024,
};
