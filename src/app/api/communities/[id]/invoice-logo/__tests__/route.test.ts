/**
 * POST /api/communities/[id]/invoice-logo — unit tests (#204 / PDF2 AC-7).
 *
 * Mocks Supabase + service-role storage + auth. Covers:
 *   (1) Happy path → 200, returns logo_storage_path + signed_thumbnail_url,
 *       and sets the path as the community's logo (#310)
 *   (2) Oversized file (>2 MB server cap) → 400 invalid_body at `file`
 *   (3) Bytes that are not PNG or JPEG → 400 invalid_body at `file`,
 *       whatever type they are declared as; the stored type is the bytes'
 *   (4) Missing `file` field → 400 invalid_body at `file`
 *   (5) Cross-org → 403, NO upload attempted
 *   (6) RLS-hidden / missing community → 404
 *   (7) Malformed UUID → 400
 *   (8) Storage path uses {community.id}/{sha256}.{ext} shape
 * and, since the upload also sets the logo (Aaron's decision on #310, 29 Nov),
 * how it sets the logo: through fn_set_invoice_logo with the caller's own
 * client, nothing stored when the image is already stored, the "already the
 * logo" answer when the function changed nothing, and its refusals; and
 * that a request a browser says comes from another site is refused before
 * anything is read.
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
/** What fn_set_invoice_logo answers. */
let setResult: { data: unknown; error: unknown } = { data: true, error: null };
const rpcMock = vi.fn();

const mockFrom = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: mockFrom, rpc: rpcMock }),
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

function makePostRequest(formData: FormData, id = COMMUNITY_ID, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(
    `http://localhost/api/communities/${id}/invoice-logo`,
    {
      method: "POST",
      body: formData,
      headers,
    },
  );
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff, 0xe0];

/** `byteSize` bytes that begin as `signature` (a PNG's by default). */
function imageBytes(byteSize = 1024, signature = PNG_SIGNATURE): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(byteSize);
  bytes.set(signature);
  return bytes;
}

function pngBlob(byteSize = 1024): Blob {
  return new Blob([imageBytes(byteSize)], { type: "image/png" });
}

/** A file refusal: 400 invalid_body at the file's field, and nothing stored or set. */
async function expectFileRefused(res: Response, error: string) {
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error, code: "invalid_body", field: "file" });
  expect(uploadMock).not.toHaveBeenCalled();
  expect(rpcMock).not.toHaveBeenCalled();
}

const NOT_AN_IMAGE = "The file is not a PNG or JPEG image.";

describe("POST /api/communities/[id]/invoice-logo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canAccessOrgReturn = true;
    billingGateResponse = null;
    communitySelectResp = {
      data: { id: COMMUNITY_ID, org_id: ORG_ID },
      error: null,
    };
    setResult = { data: true, error: null };
    rpcMock.mockImplementation(async () => setResult);

    mockFrom.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve(communitySelectResp),
        }),
      }),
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
    fd.append("file", new File([imageBytes(2 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    await expectFileRefused(res, "The image is too large. The largest accepted is 2 MB.");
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
    await expectFileRefused(res, NOT_AN_IMAGE);
  });

  const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';

  it.each([
    ["an SVG declared as PNG", new File([SVG], "logo.png", { type: "image/png" })],
    ["an SVG declared as SVG", new File([SVG], "logo.svg", { type: "image/svg+xml" })],
    ["junk bytes declared as PNG", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 1, 2])], "logo.png", { type: "image/png" })],
    ["junk bytes declared as JPEG", new File([new Uint8Array([0xff, 0xd8, 0x00, 1, 2, 3])], "logo.jpg", { type: "image/jpeg" })],
    ["an empty file", new File([], "logo.png", { type: "image/png" })],
  ])("refuses %s, at the file's field", async (_name, file) => {
    const fd = new FormData();
    fd.append("file", file);
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    await expectFileRefused(res, NOT_AN_IMAGE);
  });

  it.each([
    ["a PNG declared as SVG", PNG_SIGNATURE, "image/svg+xml", "png", "image/png"],
    ["a PNG declared as nothing", PNG_SIGNATURE, "", "png", "image/png"],
    ["a JPEG declared as PNG", JPEG_SIGNATURE, "image/png", "jpg", "image/jpeg"],
    ["a JPEG declared as JPEG", JPEG_SIGNATURE, "image/jpeg", "jpg", "image/jpeg"],
  ])("stores %s as the type its bytes are", async (_name, signature, declared, ext, stored) => {
    const fd = new FormData();
    fd.append("file", new File([imageBytes(64, signature)], "logo", { type: declared }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(200);
    const [path, , options] = uploadMock.mock.calls[0];
    expect(path).toMatch(new RegExp(`^${COMMUNITY_ID}/[0-9a-f]{64}\\.${ext}$`));
    expect(options).toMatchObject({ contentType: stored });
    expect(rpcMock).toHaveBeenCalledWith("fn_set_invoice_logo", { _community_id: COMMUNITY_ID, _path: path });
  });

  it("(4) missing file field → 400", async () => {
    const fd = new FormData();
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    await expectFileRefused(res, "Choose an image to upload, in the multipart field `file`.");
  });

  it.each([
    ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site", origin: "https://elsewhere.example" }],
    ["Sec-Fetch-Site same-site (another subdomain)", { "sec-fetch-site": "same-site", origin: "https://other.localhost" }],
    ["an Origin of another site, without Sec-Fetch-Site", { origin: "https://elsewhere.example" }],
    ["Origin null, without Sec-Fetch-Site", { origin: "null" }],
  ])("refuses a request sent from another site (%s) before reading anything", async (_name, headers) => {
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd, COMMUNITY_ID, headers), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("cross_site_request");
    expect(mockFrom).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it.each([
    ["from the same origin", { "sec-fetch-site": "same-origin", origin: "http://localhost" }],
    ["typed into the address bar (Sec-Fetch-Site none)", { "sec-fetch-site": "none" }],
    ["with the request's own Origin, without Sec-Fetch-Site", { origin: "http://localhost" }],
    ["from a client that is not a browser (neither header)", {}],
  ])("takes a request %s", async (_name, headers) => {
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd, COMMUNITY_ID, headers), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(200);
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
  it("sets the stored path as the logo through fn_set_invoice_logo", async () => {
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));

    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith("fn_set_invoice_logo", {
      _community_id: COMMUNITY_ID,
      _path: body.logo_storage_path,
    });
    const { revalidatePath } = await import("next/cache");
    expect(revalidatePath).toHaveBeenCalledWith(`/communities/${COMMUNITY_ID}`, "layout");
  });

  it("stores nothing and says so when the same image is already stored and is the logo", async () => {
    existsMock.mockResolvedValue({ data: true, error: null });
    setResult = { data: false, error: null };
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toBe("This image is already the invoice logo.");
    expect(uploadMock).not.toHaveBeenCalled();
    const { revalidatePath } = await import("next/cache");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("counts an upload refused because the same image was stored meanwhile as stored", async () => {
    existsMock.mockResolvedValueOnce({ data: false, error: null }).mockResolvedValueOnce({ data: true, error: null });
    uploadMock.mockResolvedValue({ data: null, error: { message: "The resource already exists" } });
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(200);
    expect(rpcMock).toHaveBeenCalledTimes(1);
  });

  it("answers 500 and sets nothing when the upload fails", async () => {
    uploadMock.mockResolvedValue({ data: null, error: { message: "storage down" } });
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(500);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("answers 403 when the function refuses the caller", async () => {
    setResult = { data: null, error: { code: "42501", message: "community not found" } };
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(403);
  });

  it("answers 500 when setting the logo fails otherwise", async () => {
    setResult = { data: null, error: { code: "XX000", message: "boom" } };
    const fd = new FormData();
    fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
    const { POST } = await import("../route");
    const res = await POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("The image is stored");
  });

  it("checks access, the billing gate, the type and the size before setting the logo", async () => {
    const { POST } = await import("../route");
    const send = async () => {
      const fd = new FormData();
      fd.append("file", new File([pngBlob()], "logo.png", { type: "image/png" }));
      return POST(makePostRequest(fd), { params: Promise.resolve({ id: COMMUNITY_ID }) });
    };
    canAccessOrgReturn = false;
    expect((await send()).status).toBe(403);
    canAccessOrgReturn = true;
    const { NextResponse } = await import("next/server");
    billingGateResponse = NextResponse.json({ code: "billing_disabled" }, { status: 409 });
    expect((await send()).status).toBe(409);
    billingGateResponse = null;
    const wrongType = new FormData();
    wrongType.append("file", new File([new Blob(["abc"])], "doc.txt", { type: "text/plain" }));
    expect((await POST(makePostRequest(wrongType), { params: Promise.resolve({ id: COMMUNITY_ID }) })).status).toBe(400);
    const big = new FormData();
    big.append("file", new File([imageBytes(2 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }));
    expect((await POST(makePostRequest(big), { params: Promise.resolve({ id: COMMUNITY_ID }) })).status).toBe(400);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("gives every accepted type its own extension, and reads each from its bytes", async () => {
    const { INVOICE_LOGO_EXTENSIONS, INVOICE_LOGO_FILE, INVOICE_LOGO_TYPES, invoiceLogoTypeOf } = await import("@/lib/billing/invoice-logo");
    expect(INVOICE_LOGO_FILE.accept).toEqual(["image/png", "image/jpeg"]);
    expect(INVOICE_LOGO_TYPES.map((t) => INVOICE_LOGO_EXTENSIONS[t])).toEqual(["png", "jpg"]);
    expect(invoiceLogoTypeOf(imageBytes(8))).toBe("image/png");
    expect(invoiceLogoTypeOf(imageBytes(3, JPEG_SIGNATURE.slice(0, 3)))).toBe("image/jpeg");
    expect(invoiceLogoTypeOf(imageBytes(7, PNG_SIGNATURE.slice(0, 7)))).toBeNull();
    expect(invoiceLogoTypeOf(new Uint8Array())).toBeNull();
  });
});
