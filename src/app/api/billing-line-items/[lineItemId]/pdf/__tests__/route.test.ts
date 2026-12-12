/**
 * GET /api/billing-line-items/[lineItemId]/pdf — route tests (#203 PDF1b).
 *
 * Coverage per AC6 (refined 2026-04-29):
 *   - Happy path → 200 PDF stream + correct headers.
 *   - Forbidden (caller's role rows do not reach the row's org) → 403.
 *   - Not-found (line item missing / RLS-hidden) → 404.
 *   - Unauthorized (no session) → 401.
 *   - Bad UUID → 400.
 *   - Payments ready → 200 PDF embedding the stable MGM pay link, with no
 *     checkout and no slug mutation.
 *   - Payments not ready → 200 PDF, paymentRedirectUrl=null.
 *   - A bill with no number → fn_billing_line_item_issue called, and the
 *     bill rendered as re-read under the number it gave.
 *   - A bill that has its number → rendered as read, not issued again.
 *   - Idempotency: two consecutive calls submit no provider order and embed
 *     the same link.
 *
 * The renderer is mocked because route tests assert routing/auth behavior,
 * not visual layout — the renderer's own tests cover PDF correctness.
 *
 * Loading: the user is read once, the role rows load alongside the line
 * item, and the meter, tariff, "entered by" and logo reads start before the
 * payment link resolves, while the invoice number is still allocated after
 * it and every check keeps its order.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const LINE_ITEM_ID = "550e8400-e29b-41d4-a716-446655440001";
const MICROGRID_ID = "550e8400-e29b-41d4-a716-446655440002";
const COMMUNITY_ID = "550e8400-e29b-41d4-a716-446655440003";
const ORG_ID = "550e8400-e29b-41d4-a716-446655440004";
const SCHEDULE_ID = "550e8400-e29b-41d4-a716-446655440005";

// ── Mocks ────────────────────────────────────────────────────────────────────

const releasedRouteMock = vi.fn();
vi.mock("@/lib/mgm/released-routes", () => ({ isReleasedRoute: releasedRouteMock }));
const readinessMock = vi.fn();
const stableLinkMock = vi.fn();
const checkoutMock = vi.fn();
vi.mock("@/lib/payments/compose", () => ({ composePayments: async () => ({ ok: true, data: { payments: { getReadiness: readinessMock, stablePaymentLink: stableLinkMock, ensureCheckout: checkoutMock }, dispose: async () => {} } }) }));
const renderInvoicePdfMock = vi.fn();
const mintShortSlugMock = vi.fn();

type RoleRow = { user_id: string; role: string; scope_type: string; scope_id: string | null };
const ORG_MANAGER_ROWS: RoleRow[] = [
  { user_id: "actor-user-1", role: "org_manager", scope_type: "org", scope_id: ORG_ID },
];
let callerRoles: RoleRow[] = ORG_MANAGER_ROWS;
const getCurrentUserRolesMock = vi.fn(async () => callerRoles);

vi.mock("@/lib/payments/short-slug", () => ({
  mintUniqueShortSlug: mintShortSlugMock,
}));

// Role rows are mocked; the access check itself (rolesCanAccessMicrogrid) is real.
vi.mock("@/lib/auth/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/access")>()),
  getCurrentUserRoles: getCurrentUserRolesMock,
}));

vi.mock("@/lib/invoices/render", () => ({
  renderInvoicePdf: renderInvoicePdfMock,
}));

// Service-role mock (logo download path).
const serviceDownloadMock = vi.fn().mockResolvedValue({
  data: null,
  error: { message: "no logo configured" },
});

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    storage: {
      from: () => ({
        download: serviceDownloadMock,
      }),
    },
  }),
}));

// Tracked Supabase mock state.
type FromState = {
  // Per-table response shape.
  lineItem: { data: unknown; error: unknown };
  tenant_devices: { data: unknown; error: unknown };
  rate_schedules: { data: unknown; error: unknown };
  // #269: actor lookup was `.from("user_directory").…maybeSingle()`; it
  // is now `.rpc("fn_list_visible_users", { _target_user_ids: [...] })`.
  // The mock returns an array of rows (or empty) per the RPC contract.
  fnListVisibleUsers: { data: unknown; error: unknown };
};

const fromState: FromState = {
  lineItem: { data: null, error: null },
  tenant_devices: { data: null, error: null },
  rate_schedules: { data: null, error: null },
  fnListVisibleUsers: { data: [], error: null },
};
const rateScheduleFilters: Array<[string, unknown]> = [];

/**
 * What fn_billing_line_item_issue answers. By default it numbers the bill
 * NFE-2026-00001, issued on 2 May 2026.
 */
let issueResult: { data: unknown; error: unknown };
/**
 * What the re-read of the bill (no joins) returns after it is issued. By
 * default the bill as first read, with the number and date the function gave.
 */
let rereadBill: { data: unknown; error: unknown } | undefined;
let rpcCalls: { fn: string; args: unknown }[] = [];

function issueCalls() {
  return rpcCalls.filter((c) => c.fn === "fn_billing_line_item_issue");
}

const mockGetUser = vi.fn().mockResolvedValue({
  data: { user: { id: "actor-user-1" } },
  error: null,
});

function makeFromImpl(table: string) {
  if (table === "billing_line_items") {
    return {
      select: (columns: string) => ({
        eq: () => ({
          // The first read joins the period and tenant; the re-read does not.
          maybeSingle: () => {
            if (columns.includes("billing_periods!inner")) return Promise.resolve(fromState.lineItem);
            if (rereadBill) return Promise.resolve(rereadBill);
            const issued = (issueResult.data as { invoice_number: string; issue_date: string }[] | null)?.[0];
            return Promise.resolve({
              data: { ...(fromState.lineItem.data as Record<string, unknown>), ...issued },
              error: null,
            });
          },
        }),
      }),
    };
  }
  if (table === "tenant_devices") {
    return {
      select: () => ({
        eq: () => ({
          eq: () => ({
            order: () => ({
              limit: () => Promise.resolve(fromState.tenant_devices),
            }),
          }),
        }),
      }),
    };
  }
  if (table === "rate_schedules") {
    return {
      select: () => ({
        eq: (column: string, value: unknown) => {
          rateScheduleFilters.push([column, value]);
          return {
            eq: (nextColumn: string, nextValue: unknown) => {
              rateScheduleFilters.push([nextColumn, nextValue]);
              return {
                maybeSingle: () => Promise.resolve(fromState.rate_schedules),
              };
            },
          };
        },
      }),
    };
  }
  // Re-fetch path: SELECT(invoice_number).eq(id).maybeSingle()
  throw new Error(`Unexpected table: ${table}`);
}

const mockFrom = vi.fn(makeFromImpl);

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: mockFrom,
    auth: { getUser: mockGetUser },
    rpc: vi.fn(async (fn: string, args: unknown) => {
      rpcCalls.push({ fn, args });
      if (fn === "fn_billing_line_item_issue") return issueResult;
      if (fn === "fn_list_visible_users") {
        // #269: actor lookup. Returns whatever the test sets up (default []).
        return fromState.fnListVisibleUsers;
      }
      return { data: null, error: null };
    }),
  }),
}));

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeReq(): NextRequest {
  return new NextRequest(
    `http://localhost/api/billing-line-items/${LINE_ITEM_ID}/pdf`,
    { method: "GET" },
  );
}

function lineItemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: LINE_ITEM_ID,
    created_at: "2026-04-22T08:30:00Z",
    device_id: null,
    end_kwh: 100,
    entered_at: "2026-04-22T08:30:00Z",
    entered_by_user_id: null,
    tenant_id: "hh-1",
    invoice_number: null,
    issue_date: null,
    manual_reason: null,
    paid_at: null,
    paid_by_user_id: null,
    payment_failed_at: null,
    payment_notes: null,
    payment_refunded_at: null,
    payment_status: "unpaid",
    pesapal_order_id: null,
    pesapal_redirect_url: null,
    reading_source: "edge",
    short_slug: null,
    start_kwh: 0,
    tier_breakdown: [{ label: "Tier 1", kwh: 100, amount: 50000 }],
    total_amount: 50000,
    usage_kwh: 100,
    billing_period_id: "bp-1",
    billing_periods: {
      id: "bp-1",
      microgrid_id: MICROGRID_ID,
      start_date: "2026-04-01",
      end_date: "2026-04-30",
      // Closed: a bill of an open period is drawn as a draft (below).
      status: "closed",
      rate_schedule_id: SCHEDULE_ID,
      microgrids: {
        id: MICROGRID_ID,
        community_id: COMMUNITY_ID,
        currency: "UGX",
        communities: {
          id: COMMUNITY_ID,
          invoice_config: {},
          invoice_prefix: "NFE",
          name: "X",
          org_id: ORG_ID,
          payment_provider: "pesapal",
          payment_provider_config: { provider: "pesapal" },
          payment_provider_secret_encrypted: null,
          payment_last_configured_at: null,
          organizations: {
            id: ORG_ID,
            name: "Org",
            created_at: "2026-01-01",
          },
        },
      },
    },
    tenants: {
      id: "hh-1",
      account_number: null,
      address_city: null,
      address_country: null,
      address_line1: null,
      address_line2: null,
      address_postal_code: null,
      address_region: null,
      created_at: "2026-01-01",
      customer_type: "residential",
      display_name: "Aaron",
      geography_notes: null,
      meter_serial: null,
      meter_type: "Smart Submeter",
      microgrid_id: MICROGRID_ID,
      primary_email: null,
      primary_phone: "+256",
      unit_label: null,
    },
    ...overrides,
  };
}

const LOGO_PATH = `${COMMUNITY_ID}/logo.png`;

/** A line item whose community has a logo configured (LOGO_PATH unless given). */
function lineItemRowWithLogo(logoPath: string = LOGO_PATH) {
  const base = lineItemRow();
  const period = base.billing_periods;
  const microgrid = period.microgrids;
  return {
    ...base,
    billing_periods: {
      ...period,
      microgrids: {
        ...microgrid,
        communities: {
          ...microgrid.communities,
          invoice_config: { branding: { logo_storage_path: logoPath } },
        },
      },
    },
  };
}

const RATE_SCHEDULE_ROW = {
  id: "rs-1",
  microgrid_id: MICROGRID_ID,
  service_charge: 0,
  service_charge_description: null,
  tax_rate: 0,
  tiers: [{ label: "Tier 1", min_kwh: 1, max_kwh: null, rate_per_kwh: 500 }],
  created_at: "2026-04-01",
};

beforeEach(() => {
  checkoutMock.mockClear();
  readinessMock.mockReset().mockResolvedValue({ ok: true, data: { state: "sandbox" } });
  stableLinkMock.mockReset().mockResolvedValue({ ok: true, data: { url: `https://mgm.test/api/billing-line-items/${LINE_ITEM_ID}/pay` } });
  releasedRouteMock.mockReturnValue(true);
  vi.clearAllMocks();
  rateScheduleFilters.length = 0;
  callerRoles = ORG_MANAGER_ROWS;
  rpcCalls = [];
  issueResult = { data: [{ invoice_number: "NFE-2026-00001", issue_date: "2026-05-02" }], error: null };
  rereadBill = undefined;
  // Default: row visible, helper succeeds with mint result, renderer returns
  // a tiny PDF buffer.
  fromState.lineItem = { data: lineItemRow(), error: null };
  fromState.tenant_devices = { data: [], error: null };
  fromState.rate_schedules = { data: RATE_SCHEDULE_ROW, error: null };
  fromState.fnListVisibleUsers = { data: [], error: null };
  mintShortSlugMock.mockReset().mockResolvedValue("Kp9XrA");
  renderInvoicePdfMock.mockResolvedValue(
    Buffer.from("%PDF-1.4 stub for tests", "utf8"),
  );
  mockFrom.mockImplementation(makeFromImpl);
  mockGetUser.mockResolvedValue({
    data: { user: { id: "actor-user-1" } },
    error: null,
  });
  serviceDownloadMock.mockReset().mockResolvedValue({
    data: null,
    error: { message: "no logo configured" },
  });
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe("GET /api/billing-line-items/[lineItemId]/pdf", () => {
  it("400: invalid UUID in path", async () => {
    const { GET } = await import("../route");
    const req = new NextRequest(
      `http://localhost/api/billing-line-items/not-a-uuid/pdf`,
    );
    const res = await GET(req, {
      params: Promise.resolve({ lineItemId: "not-a-uuid" }),
    });
    expect(res.status).toBe(400);
  });

  it("401: unauthenticated", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const { GET } = await import("../route");
    const res = await GET(makeReq(), {
      params: Promise.resolve({ lineItemId: LINE_ITEM_ID }),
    });
    expect(res.status).toBe(401);
  });

  it("404: line item not found / RLS-hidden", async () => {
    fromState.lineItem = { data: null, error: null };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), {
      params: Promise.resolve({ lineItemId: LINE_ITEM_ID }),
    });
    expect(res.status).toBe(404);
  });

  it("403: caller cannot access microgrid (defense-in-depth after row load)", async () => {
    callerRoles = [
      { user_id: "actor-user-1", role: "org_manager", scope_type: "org", scope_id: "another-org" },
    ];
    const { GET } = await import("../route");
    const res = await GET(makeReq(), {
      params: Promise.resolve({ lineItemId: LINE_ITEM_ID }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.reason).toBe("forbidden");
  });

  it("200: happy path returns PDF stream with correct headers", async () => {
    const { GET } = await import("../route");
    const res = await GET(makeReq(), {
      params: Promise.resolve({ lineItemId: LINE_ITEM_ID }),
    });
    expect(res.status).toBe(200);
    expect(rateScheduleFilters).toContainEqual(["id", SCHEDULE_ID]);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const cd = res.headers.get("Content-Disposition") ?? "";
    expect(cd).toMatch(/^attachment; filename="NFE-2026-\d{5}\.pdf"$/);
  });

  it("409: an unpinned historical bill cannot print a later tariff", async () => {
    fromState.lineItem = {
      data: lineItemRow({ billing_periods: {
        ...(lineItemRow().billing_periods as Record<string, unknown>),
        rate_schedule_id: null,
      } }),
      error: null,
    };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe("rate_schedule_unpinned");
    expect(rateScheduleFilters).toEqual([]);
  });

  it("explains when the pinned tariff cannot be loaded", async () => {
    fromState.rate_schedules = { data: null, error: null };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(422);
    expect((await res.json()).reason).toBe("pinned_rate_schedule_unavailable");
  });

  it.each([null, "existing-slug"])("omits gated payment links, including cached slug %s", async (slug) => {
    // Release 4 ships payment links, so simulate the pre-release gate by
    // forcing the pay/slug routes closed for this case only.
    releasedRouteMock.mockImplementation((path: string) => {
      if (path.startsWith("/p/") || path.includes("/pay")) return false;
      return true;
    });
    fromState.lineItem = { data: lineItemRow({ short_slug: slug }), error: null };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    expect(mintShortSlugMock).not.toHaveBeenCalled();
    expect(renderInvoicePdfMock.mock.calls[0][0].paymentRedirectUrl).toBeNull();
  });

  it("embeds a stable MGM link without a checkout or slug mutation", async () => {
    const { GET } = await import("../route");
    const response = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(response.status).toBe(200);
    expect(renderInvoicePdfMock.mock.calls[0][0].paymentRedirectUrl).toBe(`https://mgm.test/api/billing-line-items/${LINE_ITEM_ID}/pay`);
    expect(checkoutMock).not.toHaveBeenCalled();
    expect(mintShortSlugMock).not.toHaveBeenCalled();
  });
  it.each(["disabled", "unconfigured", "connection_error"])("still renders the invoice with no link when payment readiness is %s", async state => {
    readinessMock.mockResolvedValue({ ok: true, data: { state } });
    const { GET } = await import("../route");
    const response = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(response.status).toBe(200);
    expect(renderInvoicePdfMock.mock.calls[0][0].paymentRedirectUrl).toBeNull();
    expect(checkoutMock).not.toHaveBeenCalled();
  });

  it("a closed period's bill with no number is issued by fn_billing_line_item_issue and rendered with what it gave", async () => {
    const { GET } = await import("../route");
    const res = await GET(makeReq(), {
      params: Promise.resolve({ lineItemId: LINE_ITEM_ID }),
    });
    expect(res.status).toBe(200);
    expect(issueCalls()).toEqual([
      { fn: "fn_billing_line_item_issue", args: { _line_item_id: LINE_ITEM_ID, _require_number: true } },
    ]);
    // The route no longer numbers a bill itself.
    expect(rpcCalls.filter((c) => c.fn === "fn_next_invoice_number")).toHaveLength(0);
    expect(res.headers.get("Content-Disposition")).toContain("NFE-2026-00001.pdf");
    expect(renderInvoicePdfMock.mock.calls[0][0]).toMatchObject({
      invoiceNumber: "NFE-2026-00001",
      lineItem: { invoice_number: "NFE-2026-00001", issue_date: "2026-05-02" },
    });
  });

  it("a bill of an open period is not issued: it is rendered as a draft, with no number", async () => {
    const row = lineItemRow();
    fromState.lineItem = { data: { ...row, billing_periods: { ...row.billing_periods, status: "draft" } }, error: null };

    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    expect(issueCalls()).toHaveLength(0);
    expect(res.headers.get("Content-Disposition")).toContain(`draft-${LINE_ITEM_ID}.pdf`);
    expect(renderInvoicePdfMock.mock.calls[0][0]).toMatchObject({
      draft: true,
      lineItem: { invoice_number: null, issue_date: null },
    });
  });

  it("a draft needs no invoice prefix", async () => {
    const row = lineItemRow();
    const period = row.billing_periods;
    const microgrid = period.microgrids;
    fromState.lineItem = {
      data: {
        ...row,
        billing_periods: {
          ...period,
          status: "draft",
          microgrids: { ...microgrid, communities: { ...microgrid.communities, invoice_prefix: null } },
        },
      },
      error: null,
    };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    expect(renderInvoicePdfMock.mock.calls[0][0].draft).toBe(true);
  });

  it("a bill of an open period that already has a number is rendered under it, not as a draft", async () => {
    const row = lineItemRow({ invoice_number: "NFE-2026-00003", issue_date: "2026-04-28" });
    fromState.lineItem = { data: { ...row, billing_periods: { ...row.billing_periods, status: "draft" } }, error: null };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    expect(issueCalls()).toHaveLength(0);
    expect(res.headers.get("Content-Disposition")).toContain("NFE-2026-00003.pdf");
    expect(renderInvoicePdfMock.mock.calls[0][0].draft).toBe(false);
  });

  it("a bill that has its number is rendered as read: it is not issued again", async () => {
    const persisted = lineItemRow({ invoice_number: "NFE-2026-00001", issue_date: "2026-05-01" });
    fromState.lineItem = { data: persisted, error: null };

    const { GET } = await import("../route");
    const res = await GET(makeReq(), {
      params: Promise.resolve({ lineItemId: LINE_ITEM_ID }),
    });
    expect(res.status).toBe(200);
    expect(issueCalls()).toHaveLength(0);
    expect(res.headers.get("Content-Disposition")).toContain(
      "NFE-2026-00001.pdf",
    );
    expect(renderInvoicePdfMock.mock.calls[0][0].lineItem.issue_date).toBe("2026-05-01");
  });

  it("repeated invoice downloads do not submit provider orders", async () => {
    const { GET } = await import("../route");
    await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(checkoutMock).not.toHaveBeenCalled();
    expect(renderInvoicePdfMock.mock.calls[0][0].paymentRedirectUrl).toBe(renderInvoicePdfMock.mock.calls[1][0].paymentRedirectUrl);
  });

  it("422 missing_invoice_prefix when the function finds the prefix gone since the bill was read", async () => {
    issueResult = {
      data: null,
      error: { code: "23514", details: "missing_invoice_prefix", message: "missing_invoice_prefix: the community has no invoice prefix" },
    };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(422);
    expect((await res.json()).reason).toBe("missing_invoice_prefix");
    expect(renderInvoicePdfMock).not.toHaveBeenCalled();
  });

  it.each([
    ["the function fails", { data: null, error: { code: "23514", details: "invoice_counter_exhausted", message: "invoice_counter_exhausted: none left" } }],
    ["the function answers no row", { data: [], error: null }],
    ["the function answers no number", { data: [{ invoice_number: null, issue_date: "2026-05-02" }], error: null }],
  ])("500 invoice_number_allocation_failed, and renders nothing, when %s", async (_label, result) => {
    issueResult = result;
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(500);
    expect((await res.json()).reason).toBe("invoice_number_allocation_failed");
    expect(renderInvoicePdfMock).not.toHaveBeenCalled();
  });

  it("renders the bill as it stands under its new number, not as first read, when a regeneration wrote it in between", async () => {
    // The bill was read at 50,000; a regeneration committed 60,000 before the
    // function numbered it, so the re-read returns the regenerated bill.
    rereadBill = {
      data: lineItemRow({
        invoice_number: "NFE-2026-00001",
        issue_date: "2026-05-02",
        total_amount: 60000,
        usage_kwh: 120,
        end_kwh: 120,
        tier_breakdown: [{ label: "Tier 1", kwh: 120, amount: 60000 }],
      }),
      error: null,
    };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    const input = renderInvoicePdfMock.mock.calls[0][0];
    expect(input.invoiceNumber).toBe("NFE-2026-00001");
    expect(input.lineItem).toMatchObject({
      invoice_number: "NFE-2026-00001",
      total_amount: 60000,
      usage_kwh: 120,
      end_kwh: 120,
      tier_breakdown: [{ label: "Tier 1", kwh: 120, amount: 60000 }],
    });
  });

  it("renders the number the bill has when another download issued it first", async () => {
    // The function waited for the other download and answered its number.
    issueResult = { data: [{ invoice_number: "NFE-2026-00007", issue_date: "2026-05-02" }], error: null };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toContain("NFE-2026-00007.pdf");
    expect(renderInvoicePdfMock.mock.calls[0][0]).toMatchObject({
      invoiceNumber: "NFE-2026-00007",
      lineItem: { invoice_number: "NFE-2026-00007" },
    });
  });

  it.each([
    ["the re-read finds no number", { data: lineItemRow(), error: null }],
    ["the re-read finds no bill", { data: null, error: null }],
    ["the re-read fails", { data: null, error: { message: "read failed" } }],
  ])("500, and renders nothing, when the bill is issued and %s", async (_label, reread) => {
    rereadBill = reread;
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(500);
    expect((await res.json()).reason).toBe("invoice_number_race_unresolved");
    expect(renderInvoicePdfMock).not.toHaveBeenCalled();
  });

  it("resolves the entered-by name of the bill as stored when its reading was entered by someone else", async () => {
    fromState.lineItem = {
      data: lineItemRow({ reading_source: "manual", entered_by_user_id: "aaaaaaaa-1111-4111-8111-000000000001" }),
      error: null,
    };
    rereadBill = {
      data: lineItemRow({
        invoice_number: "NFE-2026-00001",
        issue_date: "2026-05-02",
        reading_source: "manual",
        entered_by_user_id: "aaaaaaaa-1111-4111-8111-000000000002",
      }),
      error: null,
    };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    const lookups = rpcCalls.filter((c) => c.fn === "fn_list_visible_users").map((c) => c.args);
    expect(lookups).toEqual([
      { _target_user_ids: ["aaaaaaaa-1111-4111-8111-000000000001"] },
      { _target_user_ids: ["aaaaaaaa-1111-4111-8111-000000000002"] },
    ]);
  });

  it("403: caller with no role rows", async () => {
    callerRoles = [];
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe("forbidden");
  });

  it("200: a super_admin downloads any org's bill", async () => {
    callerRoles = [{ user_id: "actor-user-1", role: "super_admin", scope_type: "org", scope_id: null }];
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
  });

  it("reads the user once and the role rows for that user", async () => {
    const { GET } = await import("../route");
    await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(mockGetUser).toHaveBeenCalledOnce();
    expect(getCurrentUserRolesMock).toHaveBeenCalledOnce();
    expect(getCurrentUserRolesMock).toHaveBeenCalledWith(expect.anything(), { id: "actor-user-1" });
  });

  it("starts the meter, tariff and logo reads before the payment link resolves, and issues the bill after it", async () => {
    fromState.lineItem = { data: lineItemRowWithLogo(), error: null };
    let releaseReadiness: (value: unknown) => void = () => {};
    readinessMock.mockReturnValue(new Promise((resolve) => { releaseReadiness = resolve; }));

    const { GET } = await import("../route");
    const response = GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    await vi.waitFor(() => {
      expect(readinessMock).toHaveBeenCalled();
      expect(mockFrom).toHaveBeenCalledWith("tenant_devices");
      expect(rateScheduleFilters).toContainEqual(["id", SCHEDULE_ID]);
      expect(serviceDownloadMock).toHaveBeenCalledWith(LOGO_PATH);
    });
    expect(issueCalls()).toHaveLength(0);

    releaseReadiness({ ok: true, data: { state: "sandbox" } });
    const res = await response;
    expect(res.status).toBe(200);
    expect(issueCalls()).toHaveLength(1);
  });

  it("does not issue the bill when the payment link step fails", async () => {
    readinessMock.mockRejectedValue(new Error("Could not load payment account"));
    const { GET } = await import("../route");
    await expect(
      GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) }),
    ).rejects.toThrow("Could not load payment account");
    expect(issueCalls()).toHaveLength(0);
  });

  it("leaves no unhandled rejection when the payment link step fails and the early reads fail too", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      fromState.lineItem = {
        data: lineItemRow({ reading_source: "manual", entered_by_user_id: "actor-user-1" }),
        error: null,
      };
      // A thenable, so the rejection exists only once the route reads it.
      fromState.fnListVisibleUsers = {
        then: (_resolve: unknown, reject: (reason: Error) => void) =>
          reject(new Error("directory read failed")),
      } as never;
      mockFrom.mockImplementation((table: string) => {
        if (table === "tenant_devices") {
          const limit = () => Promise.reject(new Error("meter read failed"));
          return { select: () => ({ eq: () => ({ eq: () => ({ order: () => ({ limit }) }) }) }) };
        }
        if (table === "rate_schedules") {
          const maybeSingle = () => Promise.reject(new Error("tariff read failed"));
          return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle }) }) }) };
        }
        return makeFromImpl(table);
      });
      readinessMock.mockRejectedValue(new Error("Could not load payment account"));

      const { GET } = await import("../route");
      await expect(
        GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) }),
      ).rejects.toThrow("Could not load payment account");
      // Node reports an unhandled rejection after the microtask queue drains.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  describe("logo", () => {
    const withLogo = lineItemRowWithLogo;

    it("passes the downloaded logo bytes to the renderer", async () => {
      fromState.lineItem = { data: withLogo(), error: null };
      serviceDownloadMock.mockResolvedValue({ data: new Blob([Buffer.from("png")]), error: null });
      const { GET } = await import("../route");
      const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
      expect(res.status).toBe(200);
      expect(renderInvoicePdfMock.mock.calls[0][0].logoBytes?.toString()).toBe("png");
    });

    it.each([
      ["another community's folder", "550e8400-e29b-41d4-a716-446655449999/logo.png"],
      ["no folder", "logo.png"],
      ["a climb out of the folder", `${COMMUNITY_ID}/../550e8400-e29b-41d4-a716-446655449999/logo.png`],
    ])("renders without a logo, and downloads nothing, when the path names %s", async (_, path) => {
      fromState.lineItem = { data: lineItemRowWithLogo(path), error: null };
      serviceDownloadMock.mockResolvedValue({ data: new Blob([Buffer.from("png")]), error: null });
      const { GET } = await import("../route");
      const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
      expect(res.status).toBe(200);
      expect(serviceDownloadMock).not.toHaveBeenCalled();
      expect(renderInvoicePdfMock.mock.calls[0][0].logoBytes).toBeNull();
    });

    it("renders without a logo, and logs it, when the download fails", async () => {
      fromState.lineItem = { data: withLogo(), error: null };
      serviceDownloadMock.mockResolvedValue({ data: null, error: { message: "gone" } });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { GET } = await import("../route");
      const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
      expect(res.status).toBe(200);
      expect(renderInvoicePdfMock.mock.calls[0][0].logoBytes).toBeNull();
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining("pdf.logo_download_failed")]);
      warn.mockRestore();
    });

    it("renders without a logo, and logs it, when the download throws", async () => {
      fromState.lineItem = { data: withLogo(), error: null };
      serviceDownloadMock.mockRejectedValue(new Error("network"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { GET } = await import("../route");
      const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
      expect(res.status).toBe(200);
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining("pdf.logo_download_threw")]);
      warn.mockRestore();
    });

    it("logs nothing about the logo when the request is refused before step 9", async () => {
      const row = withLogo();
      fromState.lineItem = {
        data: { ...row, billing_periods: { ...(row.billing_periods as Record<string, unknown>), rate_schedule_id: null } },
        error: null,
      };
      serviceDownloadMock.mockRejectedValue(new Error("network"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { GET } = await import("../route");
      const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
      expect(res.status).toBe(409);
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  it("resolves the entered-by name for a manual reading", async () => {
    fromState.lineItem = {
      data: lineItemRow({ reading_source: "manual", entered_by_user_id: "aaaaaaaa-1111-4111-8111-000000000001" }),
      error: null,
    };
    fromState.fnListVisibleUsers = {
      data: [{ user_id: "aaaaaaaa-1111-4111-8111-000000000001", first_name: "Aaron", last_name: "T", email: "a@example.com" }],
      error: null,
    };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    expect(renderInvoicePdfMock.mock.calls[0][0].enteredByUserName).toBe("Aaron T");
  });
});
