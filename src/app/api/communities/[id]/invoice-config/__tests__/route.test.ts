/**
 * PATCH /api/communities/[id]/invoice-config — unit tests (#204 / PDF2 AC-7).
 *
 * Supabase + auth helpers are mocked. Covers:
 *   (1) Happy path → 200, persists invoice_prefix + invoice_config
 *   (2) Empty invoice_prefix (null) is accepted — column allows NULL
 *   (3) Invalid hex color (Zod) → 400
 *   (4) Invalid invoice_prefix regex → 400
 *   (5) Cross-org caller → 403
 *   (6) RLS-hidden / missing community → 404 (also covers no-session)
 *   (7) Malformed JSON body → 400; other malformed bodies → 400 invalid_body,
 *       before the community is read
 *   (8) Malformed UUID → 400
 *   (9) revalidatePath called on success
 *   (10) A changed logo path outside the community's own folder → 400;
 *        one in the folder, or the stored one sent back, is saved
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const COMMUNITY_ID = "550e8400-e29b-41d4-a716-446655440010";
const ORG_ID = "550e8400-e29b-41d4-a716-446655440020";

vi.mock("@/lib/runtime/gate", () => ({
  gateRoute: async () => null,
}));

const mockRevalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));

let canAccessOrgReturn = true;
vi.mock("@/lib/auth/access", () => ({
  currentUserCanAccessOrg: async () => canAccessOrgReturn,
}));

let communitySelectResp: { data: unknown; error: unknown } = {
  data: {
    id: COMMUNITY_ID,
    org_id: ORG_ID,
    invoice_config: {},
    invoice_prefix: null,
  },
  error: null,
};
let updateError: unknown = null;
let updatePayloadCapture: Record<string, unknown> | null = null;

const mockFrom = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: mockFrom }),
}));

function makePatchRequest(body: unknown, id = COMMUNITY_ID): NextRequest {
  return new NextRequest(
    `http://localhost/api/communities/${id}/invoice-config`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

const VALID_BODY = {
  invoice_prefix: "NFE",
  invoice_config: {
    seller: { legal_name: "Acme Co" },
    branding: {
      primary_color: "#163a5f",
      accent_color: "#2f7d32",
      document_title: "Invoice",
    },
    payment: { due_days_after_issue: 8 },
    tax: { show_section: true, category_label: "VAT @ 18%", rate_pct: 18 },
    notices: {
      vat_text: null,
      payment_instructions_text: null,
      signature_disclaimer: null,
    },
  },
};

describe("PATCH /api/communities/[id]/invoice-config", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canAccessOrgReturn = true;
    communitySelectResp = {
      data: {
        id: COMMUNITY_ID,
        org_id: ORG_ID,
        invoice_config: {},
        invoice_prefix: null,
      },
      error: null,
    };
    updateError = null;
    updatePayloadCapture = null;

    mockFrom.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve(communitySelectResp),
        }),
      }),
      update: (payload: Record<string, unknown>) => {
        updatePayloadCapture = payload;
        return {
          eq: () => Promise.resolve({ error: updateError }),
        };
      },
    }));
  });

  it("(1) happy path → 200, persists prefix + config", async () => {
    const { PATCH } = await import("../route");
    const res = await PATCH(makePatchRequest(VALID_BODY), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("success");
    expect(updatePayloadCapture).toBeTruthy();
    expect(updatePayloadCapture!.invoice_prefix).toBe("NFE");
    expect(
      (updatePayloadCapture!.invoice_config as Record<string, unknown>).branding,
    ).toMatchObject({ primary_color: "#163a5f" });
  });

  it("(2) null invoice_prefix is accepted (column allows NULL)", async () => {
    const { PATCH } = await import("../route");
    const res = await PATCH(
      makePatchRequest({ ...VALID_BODY, invoice_prefix: null }),
      { params: Promise.resolve({ id: COMMUNITY_ID }) },
    );
    expect(res.status).toBe(200);
    expect(updatePayloadCapture!.invoice_prefix).toBeNull();
  });

  it("(3) invalid hex color → 400 under invoice_config", async () => {
    const { PATCH } = await import("../route");
    const badBody = {
      ...VALID_BODY,
      invoice_config: {
        ...VALID_BODY.invoice_config,
        branding: { primary_color: "not-a-hex" },
      },
    };
    const res = await PATCH(makePatchRequest(badBody), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toEqual({
      error: "Invoice configuration is invalid. See the highlighted fields.",
      field: "invoice_config",
      code: "invalid_body",
    });
    expect(updatePayloadCapture).toBeNull();
  });

  it("(4) invalid invoice_prefix regex → 400", async () => {
    const { PATCH } = await import("../route");
    const res = await PATCH(
      makePatchRequest({ ...VALID_BODY, invoice_prefix: "lowercase" }),
      { params: Promise.resolve({ id: COMMUNITY_ID }) },
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toEqual({
      error: "Invoice prefix must be 2-8 uppercase letters or digits (e.g. NFE, ACME01).",
      field: "invoice_prefix",
      code: "invalid_body",
    });
    expect(updatePayloadCapture).toBeNull();
  });

  it("(5) cross-org caller → 403", async () => {
    canAccessOrgReturn = false;
    const { PATCH } = await import("../route");
    const res = await PATCH(makePatchRequest(VALID_BODY), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(403);
    expect(updatePayloadCapture).toBeNull();
  });

  it("(6) RLS-hidden / missing community → 404", async () => {
    communitySelectResp = { data: null, error: null };
    const { PATCH } = await import("../route");
    const res = await PATCH(makePatchRequest(VALID_BODY), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(404);
  });

  it("(7) malformed JSON body → 400", async () => {
    const { PATCH } = await import("../route");
    const req = new NextRequest(
      `http://localhost/api/communities/${COMMUNITY_ID}/invoice-config`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "not-json",
      },
    );
    const res = await PATCH(req, {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(400);
  });

  it.each([
    ["an empty prefix", { ...VALID_BODY, invoice_prefix: "" }, "invoice_prefix", "Invoice prefix must be 2-8 uppercase letters or digits (e.g. NFE, ACME01)."],
    ["a missing prefix", { invoice_config: VALID_BODY.invoice_config }, "invoice_prefix", "invoice_prefix must be a string or null."],
    ["a missing invoice_config", { invoice_prefix: "NFE" }, "invoice_config", "Invoice configuration is invalid. See the highlighted fields."],
    ["an unknown top-level key", { ...VALID_BODY, extra: 1 }, undefined, "Unknown field: extra"],
    ["an array body", [VALID_BODY], undefined, "Request body must be an object"],
  ])("(7b) %s → 400 invalid_body", async (_label, payload, field, error) => {
    const { PATCH } = await import("../route");
    const res = await PATCH(makePatchRequest(payload), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error, ...(field ? { field } : {}), code: "invalid_body" });
    expect(updatePayloadCapture).toBeNull();
  });

  it("(7c) a malformed body answers 400 before the community is read or access checked", async () => {
    canAccessOrgReturn = false;
    const { PATCH } = await import("../route");
    const res = await PATCH(
      makePatchRequest({ ...VALID_BODY, invoice_prefix: 7 }),
      { params: Promise.resolve({ id: COMMUNITY_ID }) },
    );
    expect(res.status).toBe(400);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("(7d) an unknown key inside an invoice_config section is refused, nothing stored (#310)", async () => {
    const { PATCH } = await import("../route");
    const res = await PATCH(
      makePatchRequest({
        ...VALID_BODY,
        invoice_config: { ...VALID_BODY.invoice_config, payment: { due_days_after_issue: 8, extra: 1 } },
      }),
      { params: Promise.resolve({ id: COMMUNITY_ID }) },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Invoice configuration is invalid. See the highlighted fields.",
      field: "invoice_config",
      code: "invalid_body",
    });
    expect(updatePayloadCapture).toBeNull();
  });

  it("(8) malformed UUID → 400", async () => {
    const { PATCH } = await import("../route");
    const res = await PATCH(makePatchRequest(VALID_BODY, "not-a-uuid"), {
      params: Promise.resolve({ id: "not-a-uuid" }),
    });
    expect(res.status).toBe(400);
  });

  it("(9) revalidatePath('/communities/[id]', 'layout') called on success", async () => {
    const { PATCH } = await import("../route");
    await PATCH(makePatchRequest(VALID_BODY), {
      params: Promise.resolve({ id: COMMUNITY_ID }),
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith(
      `/communities/${COMMUNITY_ID}`,
      "layout",
    );
  });

  describe("(10) the logo path", () => {
    const withLogo = (path: string | null) => ({
      ...VALID_BODY,
      invoice_config: {
        ...VALID_BODY.invoice_config,
        branding: { ...VALID_BODY.invoice_config.branding, logo_storage_path: path },
      },
    });
    const OTHER = "550e8400-e29b-41d4-a716-446655440011";

    it.each([
      ["another community's folder", `${OTHER}/${"a".repeat(64)}.png`],
      ["no folder", "logo.png"],
      ["a folder below the community's", `${COMMUNITY_ID}/x/logo.png`],
      ["a climb out of the folder", `${COMMUNITY_ID}/../${OTHER}/logo.png`],
    ])("refuses %s, writing nothing", async (_, path) => {
      const { PATCH } = await import("../route");
      const res = await PATCH(makePatchRequest(withLogo(path)), {
        params: Promise.resolve({ id: COMMUNITY_ID }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: "The invoice logo must be one uploaded for this community.",
        field: "invoice_config",
        code: "invalid_body",
      });
      expect(updatePayloadCapture).toBeNull();
    });

    it.each([
      ["a file in the community's folder", `${COMMUNITY_ID}/${"a".repeat(64)}.png`],
      ["no logo", null],
      ["a blank path", ""],
    ])("saves %s", async (_, path) => {
      const { PATCH } = await import("../route");
      const res = await PATCH(makePatchRequest(withLogo(path)), {
        params: Promise.resolve({ id: COMMUNITY_ID }),
      });
      expect(res.status).toBe(200);
      expect(updatePayloadCapture).toBeTruthy();
    });

    it("saves the stored path sent back unchanged, whatever it names", async () => {
      const stored = `${OTHER}/legacy.png`;
      communitySelectResp = {
        data: {
          id: COMMUNITY_ID,
          org_id: ORG_ID,
          invoice_config: { branding: { logo_storage_path: stored } },
          invoice_prefix: null,
        },
        error: null,
      };
      const { PATCH } = await import("../route");
      const res = await PATCH(makePatchRequest(withLogo(stored)), {
        params: Promise.resolve({ id: COMMUNITY_ID }),
      });
      expect(res.status).toBe(200);
    });
  });
});
