/** Photos: the type a photo's bytes begin as, where it is stored, and the size it is shrunk to. */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { PHOTO_BUCKET, photoPath, photoTypeOf } from "../files";
import { PHOTO_LONGEST_SIDE, fitWithin } from "../shrink";

describe("photoTypeOf", () => {
  it("reads JPEG, PNG and WebP from their first bytes, whatever the file says it is", () => {
    expect(photoTypeOf(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(photoTypeOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
    expect(photoTypeOf(webp)).toBe("image/webp");
  });
  it("refuses anything else, and a file too short to tell", () => {
    expect(photoTypeOf(new TextEncoder().encode("<svg></svg>"))).toBeNull();
    expect(photoTypeOf(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x41, 0x56, 0x49, 0x20]))).toBeNull();
    expect(photoTypeOf(new Uint8Array([0xff, 0xd8]))).toBeNull();
  });
});

describe("photoPath", () => {
  it("puts the organization first, as the bucket's policies read it", () => {
    expect(photoPath({ orgId: "o", runId: "r", resultId: "s", photoId: "p", type: "image/jpeg" })).toBe("o/r/s/p.jpg");
    expect(PHOTO_BUCKET).toBe("site-check-photos");
  });
  it("is the bucket every storage call names", () => {
    const root = path.resolve(__dirname, "../../../..");
    for (const file of ["src/lib/site-checks/read.ts", "src/app/api/checks/results/[resultId]/photos/route.ts"]) {
      const calls = [...readFileSync(path.join(root, file), "utf8").matchAll(/storage\.from\(([^)]*)\)/g)].map((m) => m[1]);
      expect(calls.length, file).toBeGreaterThan(0);
      for (const call of calls) expect(call, file).toBe(JSON.stringify(PHOTO_BUCKET));
    }
  });
});

describe("fitWithin", () => {
  it("shrinks the longest side to 1600 px and keeps the shape", () => {
    expect(PHOTO_LONGEST_SIDE).toBe(1600);
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(16000, 9)).toEqual({ width: 1600, height: 1 });
  });
  it("leaves a photo already within the bound at its size", () => {
    expect(fitWithin(1600, 900)).toEqual({ width: 1600, height: 900 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });
  it("refuses an image with no size", () => {
    expect(() => fitWithin(0, 10)).toThrow();
  });
});
