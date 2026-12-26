import { describe, expect, it } from "vitest";
import { exifOrientation, stripMetadata } from "../strip-metadata";
import { ascii, has, jpegWithGps, seg } from "./fixtures/gps-jpeg";

describe("stripMetadata, JPEG", () => {
  it("drops the EXIF block with its GPS position, XMP, other APP segments and comments", () => {
    const original = jpegWithGps();
    expect(has(original, ascii("GPS-0.3476N"))).toBe(true);
    const out = stripMetadata(original, "image/jpeg")!;
    expect(out).not.toBeNull();
    expect(has(out, ascii("GPS-0.3476N"))).toBe(false);
    expect(has(out, ascii("xmpmeta"))).toBe(false);
    expect(has(out, ascii("Photoshop"))).toBe(false);
    expect(has(out, ascii("a comment"))).toBe(false);
    expect(has(out, ascii("JFIF"))).toBe(true);
    // The coded image after the start of scan is untouched.
    expect(Array.from(out.subarray(out.length - 10))).toEqual([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0xff, 0xd9]);
  });

  it("keeps the orientation, in an EXIF block that holds nothing else", () => {
    const out = stripMetadata(jpegWithGps(), "image/jpeg")!;
    expect([out[0], out[1], out[2], out[3]]).toEqual([0xff, 0xd8, 0xff, 0xe1]);
    const length = (out[4] << 8) | out[5];
    expect(exifOrientation(out.subarray(6, 4 + length))).toBe(6);
    expect(length).toBeLessThan(40);
  });

  it("adds no EXIF block when the photo had no orientation to keep", () => {
    const plain = Uint8Array.from([0xff, 0xd8, ...seg(0xfe, ascii("x")), ...seg(0xda, [1, 1, 0, 0, 63, 0]), 0x01, 0xff, 0xd9]);
    const out = stripMetadata(plain, "image/jpeg")!;
    expect(Array.from(out)).toEqual([0xff, 0xd8, ...seg(0xda, [1, 1, 0, 0, 63, 0]), 0x01, 0xff, 0xd9]);
  });

  it("refuses a JPEG whose segments run past its end", () => {
    expect(stripMetadata(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x10, 0x00, 0x01]), "image/jpeg")).toBeNull();
  });
});

function pngChunk(type: string, data: number[]): number[] {
  const n = data.length;
  return [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff, ...ascii(type), ...data, 0, 0, 0, 0];
}

describe("stripMetadata, PNG", () => {
  it("drops eXIf, tEXt, iTXt and zTXt and keeps the image chunks", () => {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const png = Uint8Array.from([
      ...sig,
      ...pngChunk("IHDR", new Array(13).fill(0)),
      ...pngChunk("eXIf", ascii("GPS-here")),
      ...pngChunk("tEXt", ascii("Comment\0where")),
      ...pngChunk("iTXt", ascii("XML:com.adobe.xmp\0")),
      ...pngChunk("zTXt", ascii("Raw\0\0z")),
      ...pngChunk("IDAT", [1, 2, 3]),
      ...pngChunk("IEND", []),
    ]);
    const out = stripMetadata(png, "image/png")!;
    expect(Array.from(out)).toEqual([...sig, ...pngChunk("IHDR", new Array(13).fill(0)), ...pngChunk("IDAT", [1, 2, 3]), ...pngChunk("IEND", [])]);
  });
});

function riffChunk(type: string, data: number[]): number[] {
  const n = data.length;
  return [...ascii(type), n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24, ...data, ...(n % 2 ? [0] : [])];
}

function riff(chunks: number[]): number[] {
  const n = chunks.length + 4;
  return [...ascii("RIFF"), n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24, ...ascii("WEBP"), ...chunks];
}

describe("stripMetadata, WebP", () => {
  it("drops EXIF and XMP, clears their VP8X flags and fixes the RIFF size", () => {
    const vp8x = [0x08 | 0x04 | 0x10, 0, 0, 0, 1, 0, 0, 1, 0, 0];
    const webp = Uint8Array.from(
      riff([...riffChunk("VP8X", vp8x), ...riffChunk("VP8L", [1, 2, 3]), ...riffChunk("EXIF", ascii("GPS-here")), ...riffChunk("XMP ", ascii("<x/>"))]),
    );
    const out = stripMetadata(webp, "image/webp")!;
    expect(Array.from(out)).toEqual(riff([...riffChunk("VP8X", [0x10, ...vp8x.slice(1)]), ...riffChunk("VP8L", [1, 2, 3])]));
  });
});
