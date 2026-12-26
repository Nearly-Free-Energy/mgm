/**
 * The two files the site checks routes take (ADR-006 decision 12): a
 * checklist as JSON, and a photo of a result. Each action declares its
 * FileInput, so the GUI host checks the type and size before it sends; the
 * route stays the authority.
 *
 * A photo is shrunk in the browser before it is sent (./shrink.ts: longest
 * side 1600 px, JPEG), so a sent photo is far below the cap; the cap is the
 * bucket's (site-check-photos, 3 MiB, 20261221110000) and check_photos'
 * bytes bound. The route reads the type from the file's first bytes, never
 * from the type the sender declares. If the bucket's types or cap change,
 * change these with them, and fn_site_checks_add_photo's extensions for a
 * new type.
 *
 * Client-safe: a type import, constants and pure functions.
 */
import type { FileInput } from "@/lib/gui/contract";

export const CHECKLIST_FILE: FileInput = {
  field: "file",
  label: "Checklist file (JSON)",
  accept: ["application/json"],
  maxBytes: 512 * 1024,
};

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];

export const PHOTO_MAX_BYTES = 3 * 1024 * 1024;

export const PHOTO_FILE: FileInput = {
  field: "file",
  label: "Photo",
  accept: [...PHOTO_TYPES],
  maxBytes: PHOTO_MAX_BYTES,
};

/** The extension a stored photo of each type gets; fn_site_checks_add_photo names the same. */
export const PHOTO_EXTENSIONS: Readonly<Record<PhotoType, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** The type `bytes` begin as, or null: what the route stores a photo as, whatever it was declared as. */
export function photoTypeOf(bytes: Uint8Array): PhotoType | null {
  const starts = (sig: readonly number[], at = 0) => bytes.length >= at + sig.length && sig.every((b, i) => bytes[at + i] === b);
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  // "RIFF" .... "WEBP"
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

/**
 * Where a photo is stored in the site-check-photos bucket: one folder per
 * organization, then the run, the result and the photo's own id. The
 * bucket's policies key on the first folder, and fn_site_checks_add_photo
 * refuses any other path for the result.
 */
export function photoPath(p: { orgId: string; runId: string; resultId: string; photoId: string; type: PhotoType }): string {
  return `${p.orgId}/${p.runId}/${p.resultId}/${p.photoId}.${PHOTO_EXTENSIONS[p.type]}`;
}

/**
 * The bucket the photos are in (20261221110000). The routes name it as a
 * literal in each `storage.from(...)` call, which payments-route-boundary.test.ts
 * reads; files.test.ts holds the two the same.
 */
export const PHOTO_BUCKET = "site-check-photos";

/** How long a signed link to a photo lasts, in seconds: long enough to look, short enough not to be passed on. */
export const PHOTO_LINK_SECONDS = 300;
