/**
 * POST /api/communities/[id]/invoice-logo — unit tests (#204 / PDF2 AC-7).
 *
 * Mocks Supabase + service-role storage + auth. Covers:
 *   (1) Happy path → 200, returns logo_storage_path + signed_thumbnail_url,
 *       and sets the path as the community's logo (#310)
 *   (2) Oversized file (>2 MB server cap) → 400
 *   (3) Wrong MIME → 400
 *   (4) Missing `file` field → 400
 *   (5) Cross-org → 403, NO upload attempted
 *   (6) RLS-hidden / missing community → 404
 *   (7) Malformed UUID → 400
 *   (8) Storage path uses {community.id}/{sha256}.{ext} shape
 * and, since the upload also sets the logo (Aaron's decision on #310, 29 Nov),
 * how it writes invoice_config: the other keys kept, nothing written when the
 * image is already the logo or already stored, and a compare-and-set that
 * reads again when the settings changed in between.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Set the env var BEFORE importing the route module — `service.ts` enforces
// this at module-load.
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "service-role-test-key";
process.env.MGM_PUBLIC_SUPABASE_URL ??= "http://localhost:54321";

const COMMUNITY_ID = "550e8400-e29b-41d4-a716-446655440010";
const ORG_ID = "550e8400-e29b-41d4-a716-446655440020";
let billingGateResponse: Response | null = null;

vi.mock("@/lib/runtime/gate", () => ({
  gateRoute: async () => billingGateResponse,
}));

let canAccessOrgReturn = true;
vi.mock("@/lib/auth/access", () => ({
  currentUserCanAccessOrg: async () => canAccessOrgReturn,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let communitySelectResp: { data: unknown; error: unknown } = {
  data: { id: COMMUNITY_ID, org_id: ORG_ID },
  error: null,
};
/** What each read of invoice_config answers, in turn; the last repeats. */
let configReads: unknown[] = [{}];
let configReadCount = 0;
/** What each compare-and-set update answers, in turn; the last repeats. */
let updateResults: { data: unknown; error: unknown }[] = [{ data: [{ id: COMMUNITY_ID }], error: null }];
const updateMock = vi.fn();

const mockFrom = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: mockFrom }),
}));

const uploadMock = vi.fn();
const existsMock = vi.fn();
const createSignedUrlMock = vi.fn();
const storageFromMock = vi.fn(() => ({
  exists: existsMock,
  upload: uploadMock,
  createSignedUrl: createSignedUrlMock,
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    storage: { from: storageFromMock },
  }),
}));

function makePostRequest(formData: FormData, id = COMMUNITY_ID): NextRequest {
  return new NextRequest(
    `http://localhost/api/communities/${id}/invoice-logo`,
    {
      method: "POST",
      body: formData,
    },
  );
}

function pngBlob(byteSize = 1024): Blob {
  const bytes = new Uint8Array(byteSize);
  // PNG magic header — not strictly required (server only checks file.type)
  // but useful for reader-friendliness.
  bytes[0] = 0x89;
  bytes[1] = 0x50;
  bytes[2] = 0x4e;
  bytes[3] = 0x47;
  return new Blob([bytes], { type: "image/png" });
}

describe("POST /api/communities/[id]/invoice-logo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canAccessOrgReturn = true;
    billingGateResponse = null;
    communitySelectResp = {
      data: { id: COMMUNITY_ID, org_id: ORG_ID },
      error: null,
    };
    configReads = [{}];
    configReadCount = 0;
    updateResults = [{ data: [{ id: COMMUNITY_ID }], error: null }];
    let updateCount = 0;

    mockFrom.mockImplementation(() => ({
      select: (columns: string) => ({
        eq: () => ({
          maybeSingle: () => {
            if (columns !== "invoice_config") return Promise.resolve(communitySelectResp);
            const config = configReads[Math.min(configReadCount++, configReads.length - 1)];
            return Promise.resolve({ data: { invoice_config: config }, error: null });
          },
        }),
      }),
      update: (values: unknown) => {
        // Records each filter by column: `eq` its value, `is` "is.<value>".
        const filters: Record<string, unknown> = {};
        const builder = {
          eq: (column: string, expected: unknown) => ((filters[column] = expected), builder),
          is: (column: string, expected: unknown) => ((filters[column] = `is.${expected}`), builder),
          select: () => {
            updateMock(values, filters);
            return Promise.resolve(updateResults[Math.min(updateCount++, updateResults.length - 1)]);
          },
        };
        return builder;
      },
    }));

    existsMock.mockResolvedValue({ data: false, error: null });
    uploadMock.mockResolvedValue({
      data: { path: `${COMMUNITY_ID}/file.png` },
      error: null,
    });
    createSignedUrlMock.mockResolvedValue({
      data: {
        signedUrl: "https://storage.example.com/signed-thumb-url",
      },
      error: null,
    });
  });

  it("(1) happy path → 200 with logo_storage_path + signed_thumbnail_url", async () => {
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.logo_storage_path).toBeTypeOf("string");
    expect(body.logo_storage_path).toMatch(
      new RegExp(`^${COMMUNITY_ID}/[0-9a-f]{64}\\.png$`),
    );
    expect(body.signed_thumbnail_url).toBe(
      "https://storage.example.com/signed-thumb-url",
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(body.message).toBe("The invoice logo is set.");
  });

  it("(2) oversized file (>2 MB) → 400", async () => {
    const fd = new FormData();
    const oversized = new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], {
      type: "image/png",
    });
    fd.append("file", new File([oversized], "big.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(400);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("(3) wrong MIME → 400", async () => {
    const fd = new FormData();
    fd.append(
      "file",
      new File([new Blob(["abc"])], "doc.txt", { type: "text/plain" }),
    );

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(400);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("(4) missing file field → 400", async () => {
    const fd = new FormData();
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(400);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("(5) cross-org → 403 and NO upload attempted (permission-FIRST)", async () => {
    canAccessOrgReturn = false;
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(403);
    // The route must reject BEFORE touching storage.
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("rejects upload while billing is disabled before parsing or uploading the body", async () => {
    const { NextResponse } = await import("next/server");
    billingGateResponse = NextResponse.json(
      { code: "billing_disabled" },
      { status: 409 },
    );
    const formData = new FormData();
    formData.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const response = await POST(makePostRequest(formData), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });

    expect(response.status).toBe(409);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("(6) RLS-hidden / missing community → 404", async () => {
    communitySelectResp = { data: null, error: null };
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(404);
  });

  it("(7) malformed UUID → 400", async () => {
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd, "not-a-uuid"), {
      params: Promise.resolve({ id: "not-a-uuid" }),
    });
    expect(res.status).toBe(400);
  });

  it("(8) storage path follows {community}/{sha256}.{ext} shape", async () => {
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(200);
    const uploadCall = uploadMock.mock.calls[0];
    const storagePath = uploadCall[0] as string;
    expect(storagePath.startsWith(`${COMMUNITY_ID}/`)).toBe(true);
    expect(storagePath).toMatch(
      new RegExp(`^${COMMUNITY_ID}/[0-9a-f]{64}\\.png$`),
    );
  });

  // The upload also sets the logo (Aaron's decision on #310, 29 Nov).
  it("sets the stored path as the logo, keeping every other invoice setting", async () => {
    configReads = [
      {
        seller: { legal_name: "Example Ltd" },
        branding: { primary_color: "#112233", logo_storage_path: `${COMMUNITY_ID}/old.png` },
        tax: { show_section: false },
      },
    ];
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(updateMock).toHaveBeenCalledTimes(1);
    const [values, filters] = updateMock.mock.calls[0];
    expect(values).toEqual({
      invoice_config: {
        seller: { legal_name: "Example Ltd" },
        branding: { primary_color: "#112233", logo_storage_path: body.logo_storage_path },
        tax: { show_section: false },
      },
    });
    // Compare-and-set against the invoice_config it read, section by
    // section, an absent section compared as null.
    expect(filters).toEqual({
      id: COMMUNITY_ID,
      "invoice_config->branding": JSON.stringify({ primary_color: "#112233", logo_storage_path: `${COMMUNITY_ID}/old.png` }),
      "invoice_config->seller": JSON.stringify({ legal_name: "Example Ltd" }),
      "invoice_config->tax": JSON.stringify({ show_section: false }),
      "invoice_config->payment": "is.null",
      "invoice_config->notices": "is.null",
    });
  });

  it("stores and writes nothing when the same image is already stored and is the logo", async () => {
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const first = await (await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) })).json();

    uploadMock.mockClear();
    updateMock.mockClear();
    existsMock.mockResolvedValue({ data: true, error: null });
    configReads = [{ branding: { logo_storage_path: first.logo_storage_path } }];
    configReadCount = 0;
    const again = new FormData();
    again.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const res = await POST(makePostRequest(again), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.logo_storage_path).toBe(first.logo_storage_path);
    expect(body.message).toBe("This image is already the invoice logo.");
    expect(uploadMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("counts an upload refused because the same image was stored meanwhile as stored", async () => {
    existsMock.mockResolvedValueOnce({ data: false, error: null }).mockResolvedValueOnce({ data: true, error: null });
    uploadMock.mockResolvedValue({ data: null, error: { message: "The resource already exists" } });
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(200);
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it("answers 500 and sets nothing when the upload fails", async () => {
    uploadMock.mockResolvedValue({ data: null, error: { message: "storage down" } });
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(500);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("reads again when the settings changed between its read and its write, keeping the newer settings", async () => {
    configReads = [{ tax: { show_section: false } }, { tax: { show_section: false }, notices: { vat_text: "Saved meanwhile" } }];
    updateResults = [
      { data: [], error: null },
      { data: [{ id: COMMUNITY_ID }], error: null },
    ];
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(200);
    expect(updateMock).toHaveBeenCalledTimes(2);
    const [values, filters] = updateMock.mock.calls[1];
    expect(values.invoice_config.notices).toEqual({ vat_text: "Saved meanwhile" });
    expect(filters["invoice_config->notices"]).toBe(JSON.stringify({ vat_text: "Saved meanwhile" }));
  });

  it("answers 409 when the settings keep changing under it", async () => {
    updateResults = [{ data: [], error: null }];
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(409);
    expect(updateMock).toHaveBeenCalledTimes(3);
  });

  it("gives every accepted type its own extension", async () => {
    const { INVOICE_LOGO_EXTENSIONS, INVOICE_LOGO_FILE, isInvoiceLogoType } = await import("@/lib/billing/invoice-logo");
    expect(INVOICE_LOGO_FILE.accept.length).toBeGreaterThan(0);
    for (const type of INVOICE_LOGO_FILE.accept) {
      expect(isInvoiceLogoType(type), type).toBe(true);
      if (isInvoiceLogoType(type)) expect(INVOICE_LOGO_EXTENSIONS[type], type).toMatch(/^[a-z]+$/);
    }
    const { POST } = await import("../route");
    for (const type of INVOICE_LOGO_FILE.accept) {
      uploadMock.mockClear();
      const fd = new FormData();
      fd.append("file", new File([pngBlob()], "logo", { type }));
      const res = await POST(makePostRequest(fd), {
        params: Promise.resolve({ id: COMMUNITY_ID }),
      });
      expect(res.status, type).toBe(200);
      const storagePath = uploadMock.mock.calls[0][0] as string;
      expect(isInvoiceLogoType(type) && storagePath.endsWith(`.${INVOICE_LOGO_EXTENSIONS[type]}`), type).toBe(true);
    }
  });
});
