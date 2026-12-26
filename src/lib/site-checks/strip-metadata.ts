/**
 * Removes a photo's metadata before it is stored (RFC #525, ADR-013
 * decision 7 as accepted): the camera's EXIF block with its GPS position,
 * XMP, comments and text chunks. The run page already re-encodes every
 * photo it sends (./shrink.ts), but `checks.add-photo` also takes a file
 * from the API and the command line, which arrives as the camera wrote it.
 *
 * No image library: each format is a list of segments or chunks, and the
 * metadata ones are dropped whole.
 * - JPEG: APP1 to APP15 and COM segments go; APP0 (JFIF) and every coding
 *   segment stay. The EXIF orientation is kept: when the dropped EXIF block
 *   named one other than 1, a new APP1 carrying that tag alone is written,
 *   so the photo still shows upright.
 * - PNG: the eXIf, tEXt, iTXt and zTXt chunks go.
 * - WebP: the EXIF and "XMP " chunks go, and the VP8X header's flags for
 *   them are cleared.
 *
 * Answers null for a file whose structure cannot be walked, so the route
 * refuses it rather than storing it as it came.
 *
 * Pure and client-safe.
 */
import type { PhotoType } from "./files";

export function stripMetadata(bytes: Uint8Array, type: PhotoType): Uint8Array | null {
  if (type === "image/jpeg") return stripJpeg(bytes);
  if (type === "image/png") return stripPng(bytes);
  return stripWebp(bytes);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ── JPEG ───────────────────────────────────────────────────────────────────

/** The orientation (1-8) an APP1 EXIF segment's first image directory names, or null. */
export function exifOrientation(segment: Uint8Array): number | null {
  // "Exif\0\0", then a TIFF header.
  const exif = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
  if (segment.length < 14 || !exif.every((b, i) => segment[i] === b)) return null;
  const t = segment.subarray(6);
  const little = t[0] === 0x49 && t[1] === 0x49;
  if (!little && !(t[0] === 0x4d && t[1] === 0x4d)) return null;
  const view = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  if (t.length < 8 || u16(2) !== 42) return null;
  const ifd = u32(4);
  if (ifd + 2 > t.length) return null;
  const entries = u16(ifd);
  for (let i = 0; i < entries; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > t.length) return null;
    if (u16(at) === 0x0112 && u16(at + 2) === 3) {
      const value = u16(at + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

/** An APP1 segment whose EXIF holds the orientation alone. */
function orientationSegment(orientation: number): Uint8Array {
  const body = [
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF header, first directory at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, // Orientation, SHORT, 1
    0x00, 0x00, 0x00, 0x00, // no next directory
  ];
  const length = body.length + 2;
  return Uint8Array.from([0xff, 0xe1, length >> 8, length & 0xff, ...body]);
}

function stripJpeg(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let orientation: number | null = null;
  let at = 2;
  for (;;) {
    if (at >= bytes.length || bytes[at] !== 0xff) return null;
    let marker = bytes[at + 1];
    // Fill bytes: any number of 0xFF before a marker.
    while (marker === 0xff && at + 2 < bytes.length) {
      at += 1;
      marker = bytes[at + 1];
    }
    if (marker === undefined) return null;
    if (marker === 0xd9) {
      kept.push(bytes.subarray(at, at + 2));
      break;
    }
    // Markers with no length: TEM and the restart markers.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      kept.push(bytes.subarray(at, at + 2));
      at += 2;
      continue;
    }
    if (at + 4 > bytes.length) return null;
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2 || at + 2 + length > bytes.length) return null;
    const segment = bytes.subarray(at, at + 2 + length);
    if (marker === 0xda) {
      // Start of scan: the coded image and everything after it stay as they are.
      kept.push(bytes.subarray(at));
      break;
    }
    if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) {
      if (marker === 0xe1 && orientation === null) orientation = exifOrientation(segment.subarray(4));
    } else {
      kept.push(segment);
    }
    at += 2 + length;
  }
  if (orientation !== null && orientation !== 1) kept.splice(1, 0, orientationSegment(orientation));
  return concat(kept);
}

// ── PNG ────────────────────────────────────────────────────────────────────

const PNG_DROPPED = new Set(["eXIf", "tEXt", "iTXt", "zTXt"]);

function fourcc(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

function stripPng(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let at = 8;
  for (;;) {
    if (at + 12 > bytes.length) return null;
    const length = view.getUint32(at);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    const type = fourcc(bytes, at + 4);
    if (!PNG_DROPPED.has(type)) kept.push(bytes.subarray(at, end));
    at = end;
    if (type === "IEND") break;
  }
  return concat(kept);
}

// ── WebP ───────────────────────────────────────────────────────────────────

const WEBP_DROPPED = new Set(["EXIF", "XMP "]);

function stripWebp(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffEnd = 8 + view.getUint32(4, true);
  if (riffEnd > bytes.length) return null;
  const kept: Uint8Array[] = [];
  let at = 12;
  while (at < riffEnd) {
    if (at + 8 > riffEnd) return null;
    const type = fourcc(bytes, at);
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size % 2);
    if (end > riffEnd) return null;
    if (!WEBP_DROPPED.has(type)) {
      const chunk = bytes.slice(at, end);
      // VP8X flags: bit 3 EXIF, bit 2 XMP.
      if (type === "VP8X" && size >= 1) chunk[8] &= ~(0x08 | 0x04);
      kept.push(chunk);
    }
    at = end;
  }
  const body = concat(kept);
  const out = new Uint8Array(12 + body.length);
  out.set(bytes.subarray(0, 12));
  new DataView(out.buffer).setUint32(4, 4 + body.length, true);
  out.set(body, 12);
  return out;
}
