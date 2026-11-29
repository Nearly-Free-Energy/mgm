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

export const INVOICE_LOGO_FILE: FileInput = {
  field: "file",
  label: "Logo image",
  accept: ["image/png", "image/jpeg", "image/svg+xml"],
  maxBytes: 2 * 1024 * 1024,
};
