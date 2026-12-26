/**
 * POST /api/checks/results/[resultId]/photos (checks.add-photo): the photo
 * is stored without its metadata, whatever sent it (ADR-013 decision 7).
 * The database's part (the path, the object, the run) is in
 * src/lib/supabase/__tests__/site_checks.test.ts; the stripping itself in
 * src/lib/site-checks/__tests__/strip-metadata.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ascii, has, jpegWithGps } from "@/lib/site-checks/__tests__/fixtures/gps-jpeg";

const ids = {
  org: "00000000-0000-4000-8000-000000000001",
  run: "00000000-0000-4000-8000-000000000002",
  result: "00000000-0000-4000-8000-000000000003",
  microgrid: "00000000-0000-4000-8000-000000000004",
};

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  remove: vi.fn(),
  rpc: vi.fn(),
  resultContext: vi.fn(),
}));

vi.mock("@/lib/runtime/gate", () => ({ gateRoute: async () => null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u" } } }) },
    rpc: mocks.rpc,
    storage: {
      from: () => ({
        upload: mocks.upload,
        remove: mocks.remove,
        createSignedUrl: async () => ({ data: { signedUrl: "https://signed.test/x" }, error: null }),
      }),
    },
  }),
}));
vi.mock("@/lib/site-checks/read", async (original) => ({
  ...(await original<typeof import("@/lib/site-checks/read")>()),
  resultContext: mocks.resultContext,
}));

import { POST } from "../route";

function send(bytes: Uint8Array) {
  const form = new FormData();
  form.set("file", new File([Uint8Array.from(bytes)], "camera.jpg", { type: "image/jpeg" }));
  return POST(new NextRequest(`https://mgm.test/api/checks/results/${ids.result}/photos`, { method: "POST", body: form }), {
    params: Promise.resolve({ resultId: ids.result }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resultContext.mockResolvedValue({ resultId: ids.result, runId: ids.run, orgId: ids.org, microgridId: ids.microgrid });
  mocks.upload.mockResolvedValue({ data: {}, error: null });
  mocks.rpc.mockResolvedValue({ data: { id: "p", added_at: "2026-12-22T08:00:00Z" }, error: null });
});

describe("POST /api/checks/results/[resultId]/photos", () => {
  it("stores a camera JPEG without its GPS position, and records the size it stored", async () => {
    const original = jpegWithGps();
    expect(has(original, ascii("GPS-0.3476N"))).toBe(true);
    const response = await send(original);
    expect(response.status).toBe(201);
    const stored = mocks.upload.mock.calls[0][1] as Uint8Array;
    expect(has(stored, ascii("GPS-0.3476N"))).toBe(false);
    expect(has(stored, ascii("xmpmeta"))).toBe(false);
    expect(stored.length).toBeLessThan(original.length);
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ _bytes: stored.length, _content_type: "image/jpeg" });
  });

  it("refuses a JPEG it cannot walk, and stores nothing", async () => {
    const response = await send(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x40, 0x00, 1, 2, 3]));
    expect(response.status).toBe(400);
    expect(mocks.upload).not.toHaveBeenCalled();
  });
});
