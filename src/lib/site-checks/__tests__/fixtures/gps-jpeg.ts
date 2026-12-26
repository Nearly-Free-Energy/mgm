/** A JPEG whose EXIF carries an orientation and a GPS block, with XMP, a Photoshop block and a comment. */
export const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
export const seg = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
export const has = (bytes: Uint8Array, needle: number[]) => {
  outer: for (let i = 0; i + needle.length <= bytes.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
};

/** A little-endian EXIF block: Orientation 6 and a GPS directory holding a latitude ref and a marker text. */
function exifWithGps(): number[] {
  const tiff: number[] = [];
  const u16 = (v: number) => [v & 0xff, v >> 8];
  const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24];
  tiff.push(0x49, 0x49, ...u16(42), ...u32(8));
  // IFD0 at 8: two entries (Orientation, GPS pointer), then next = 0.
  const gpsAt = 8 + 2 + 2 * 12 + 4;
  tiff.push(...u16(2));
  tiff.push(...u16(0x0112), ...u16(3), ...u32(1), ...u16(6), 0, 0);
  tiff.push(...u16(0x8825), ...u16(4), ...u32(1), ...u32(gpsAt));
  tiff.push(...u32(0));
  // GPS IFD: GPSLatitudeRef "N", and GPSAreaInformation pointing at a marker text.
  const text = ascii("GPS-0.3476N-32.5825E");
  const textAt = gpsAt + 2 + 2 * 12 + 4;
  tiff.push(...u16(2));
  tiff.push(...u16(0x0001), ...u16(2), ...u32(2), ...ascii("N"), 0, 0, 0);
  tiff.push(...u16(0x001c), ...u16(7), ...u32(text.length), ...u32(textAt));
  tiff.push(...u32(0), ...text);
  return [...ascii("Exif"), 0, 0, ...tiff];
}

export function jpegWithGps(): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8,
    ...seg(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...seg(0xe1, exifWithGps()),
    ...seg(0xe1, [...ascii("http://ns.adobe.com/xap/1.0/"), 0, ...ascii("<x:xmpmeta/>")]),
    ...seg(0xed, ascii("Photoshop 3.0")),
    ...seg(0xfe, ascii("a comment")),
    ...seg(0xdb, [0, ...new Array(64).fill(1)]),
    ...seg(0xda, [1, 1, 0, 0, 63, 0]),
    0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78,
    0xff, 0xd9,
  ]);
}

