/**
 * Shrinks a photo in the browser before it is sent (ADR-013 decision 7;
 * docs/site-checks.md § 8): its longest side to at most 1600 px, as JPEG,
 * so a phone's 4,000 px photo goes out as a few hundred kilobytes on a weak
 * signal. A photo already within the bound is still re-encoded, which drops
 * its location and other metadata before it leaves the phone.
 *
 * `fitWithin` is pure and tested; `shrinkPhoto` needs a browser (an
 * ImageBitmap and a canvas) and is used only by the run page.
 */

export const PHOTO_LONGEST_SIDE = 1600;
export const PHOTO_JPEG_QUALITY = 0.82;

/** The size an image of `width` by `height` is drawn at so that its longest side is at most `max`. */
export function fitWithin(width: number, height: number, max = PHOTO_LONGEST_SIDE): { width: number; height: number } {
  if (!(width > 0 && height > 0)) throw new Error("fitWithin: the image has no size");
  const longest = Math.max(width, height);
  if (longest <= max) return { width: Math.round(width), height: Math.round(height) };
  const scale = max / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The photo as a JPEG whose longest side is at most PHOTO_LONGEST_SIDE. The
 * orientation the camera recorded is applied (`imageOrientation:
 * "from-image"`), so a portrait photo stays upright once its metadata is
 * gone.
 */
export async function shrinkPhoto(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const size = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("shrinkPhoto: no 2D canvas");
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", PHOTO_JPEG_QUALITY));
    if (!blob) throw new Error("shrinkPhoto: the photo could not be encoded");
    return { blob, ...size };
  } finally {
    bitmap.close();
  }
}
