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
 *   - Invoice number first-render branch → fn_next_invoice_number called +
 *     persisted via UPDATE.
 *   - Invoice number stability → second call uses persisted value, RPC
 *     NOT called again.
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

// Captured updates to billing_line_items so tests can assert the persist.
const capturedUpdates: { invoice_number?: string }[] = [];
let updateError: { code?: string; message: string } | null = null;
/**
 * The bill the invoice-number UPDATE returns, before the number is added:
 * by default the bill as first read. `null` when the UPDATE matches no row
 * (another download numbered the bill first).
 */
let storedBill: Record<string, unknown> | null | undefined;
/** What a re-read of the bill (no joins) returns. */
let rereadBill: { data: unknown; error: unknown } | undefined;
let rpcCalls: { fn: string; args: unknown }[] = [];
let rpcCounter = 1;

const mockGetUser = vi.fn().mockResolvedValue({
  data: { user: { id: "actor-user-1" } },
  error: null,
});

function makeFromImpl(table: string) {
  if (table === "billing_line_items") {
    return {
      select: (columns: string) => ({
        eq: () => ({
          // The first read joins the period and tenant; a re-read does not.
          maybeSingle: () =>
            Promise.resolve(columns.includes("billing_periods!inner") || !rereadBill ? fromState.lineItem : rereadBill),
        }),
      }),
      update: (payload: Record<string, unknown>) => ({
        eq: () => ({
          is: () => ({
            select: () => ({
              maybeSingle: () => {
                capturedUpdates.push(payload as { invoice_number: string });
                if (updateError) {
                  const err = updateError;
                  updateError = null; // surface only once
                  return Promise.resolve({ data: null, error: err });
                }
                const base = storedBill === undefined ? (fromState.lineItem.data as Record<string, unknown>) : storedBill;
                return Promise.resolve({ data: base === null ? null : { ...base, ...payload }, error: null });
              },
            }),
          }),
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
      if (fn === "fn_next_invoice_number") {
        return { data: rpcCounter++, error: null };
      }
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
  capturedUpdates.length = 0;
  rpcCalls = [];
  rpcCounter = 1;
  updateError = null;
  storedBill = undefined;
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

  it("invoice number first-render → fn_next_invoice_number called, persisted via UPDATE", async () => {
    const { GET } = await import("../route");
    const res = await GET(makeReq(), {
      params: Promise.resolve({ lineItemId: LINE_ITEM_ID }),
    });
    expect(res.status).toBe(200);
    expect(rpcCalls).toContainEqual(
      expect.objectContaining({ fn: "fn_next_invoice_number" }),
    );
    // The route persists the formatted number.
    expect(capturedUpdates).toHaveLength(1);
    expect(capturedUpdates[0].invoice_number).toMatch(/^NFE-\d{4}-\d{5}$/);
  });

  it("invoice number stability → second call reuses persisted value, RPC NOT called", async () => {
    const persisted = lineItemRow({ invoice_number: "NFE-2026-00001" });
    fromState.lineItem = { data: persisted, error: null };

    const { GET } = await import("../route");
    const res = await GET(makeReq(), {
      params: Promise.resolve({ lineItemId: LINE_ITEM_ID }),
    });
    expect(res.status).toBe(200);
    // Stability invariant: no fn_next_invoice_number call AND no UPDATE.
    expect(
      rpcCalls.filter((c) => c.fn === "fn_next_invoice_number"),
    ).toHaveLength(0);
    expect(capturedUpdates).toHaveLength(0);
    // Filename uses the persisted value.
    expect(res.headers.get("Content-Disposition")).toContain(
      "NFE-2026-00001.pdf",
    );
  });

  it("repeated invoice downloads do not submit provider orders", async () => {
    const { GET } = await import("../route");
    await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(checkoutMock).not.toHaveBeenCalled();
    expect(renderInvoicePdfMock.mock.calls[0][0].paymentRedirectUrl).toBe(renderInvoicePdfMock.mock.calls[1][0].paymentRedirectUrl);
  });

  it("invoice number race: 23505 unique violation → reload + use persisted value", async () => {
    // The route allocates via fn_next_invoice_number, then UPDATE…IS NULL,
    // which fails with 23505 (a concurrent winner reached the same number);
    // the re-read returns the number that download stored.
    updateError = { code: "23505", message: "unique_violation" };
    rereadBill = { data: lineItemRow({ invoice_number: "NFE-2026-99999" }), error: null };

    const { GET } = await import("../route");
    const res = await GET(makeReq(), {
      params: Promise.resolve({ lineItemId: LINE_ITEM_ID }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toContain(
      "NFE-2026-99999.pdf",
    );
    expect(renderInvoicePdfMock.mock.calls[0][0].lineItem.invoice_number).toBe("NFE-2026-99999");
  });

  it("renders the bill as stored with its new number, not as first read, when a regeneration wrote it in between", async () => {
    // The bill was read at 50,000; a regeneration committed 60,000 before the
    // UPDATE stored the number, so the UPDATE returns the regenerated bill.
    storedBill = lineItemRow({
      total_amount: 60000,
      usage_kwh: 120,
      end_kwh: 120,
      tier_breakdown: [{ label: "Tier 1", kwh: 120, amount: 60000 }],
    });
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    const input = renderInvoicePdfMock.mock.calls[0][0];
    expect(input.invoiceNumber).toBe(capturedUpdates[0].invoice_number);
    expect(input.lineItem).toMatchObject({
      invoice_number: capturedUpdates[0].invoice_number,
      total_amount: 60000,
      usage_kwh: 120,
      end_kwh: 120,
      tier_breakdown: [{ label: "Tier 1", kwh: 120, amount: 60000 }],
    });
  });

  it("renders the bill as re-read, with the number it has, when another download numbered it first", async () => {
    // The UPDATE matches no row: its number was never stored, so it is never shown.
    storedBill = null;
    rereadBill = { data: lineItemRow({ invoice_number: "NFE-2026-00007", total_amount: 60000 }), error: null };
    const { GET } = await import("../route");
    const res = await GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) });
    expect(res.status).toBe(200);
    expect(capturedUpdates).toHaveLength(1);
    expect(capturedUpdates[0].invoice_number).not.toBe("NFE-2026-00007");
    expect(res.headers.get("Content-Disposition")).toContain("NFE-2026-00007.pdf");
    expect(renderInvoicePdfMock.mock.calls[0][0]).toMatchObject({
      invoiceNumber: "NFE-2026-00007",
      lineItem: { invoice_number: "NFE-2026-00007", total_amount: 60000 },
    });
  });

  it.each([
    ["the re-read finds no number", { data: lineItemRow(), error: null }],
    ["the re-read finds no bill", { data: null, error: null }],
    ["the re-read fails", { data: null, error: { message: "read failed" } }],
  ])("500, and renders nothing, when the UPDATE matches no row and %s", async (_label, reread) => {
    storedBill = null;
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
    storedBill = lineItemRow({ reading_source: "manual", entered_by_user_id: "aaaaaaaa-1111-4111-8111-000000000002" });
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

  it("starts the meter, tariff and logo reads before the payment link resolves, and allocates the invoice number after it", async () => {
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
    expect(rpcCalls.filter((c) => c.fn === "fn_next_invoice_number")).toHaveLength(0);
    expect(capturedUpdates).toHaveLength(0);

    releaseReadiness({ ok: true, data: { state: "sandbox" } });
    const res = await response;
    expect(res.status).toBe(200);
    expect(rpcCalls.filter((c) => c.fn === "fn_next_invoice_number")).toHaveLength(1);
    expect(capturedUpdates).toHaveLength(1);
  });

  it("allocates no invoice number when the payment link step fails", async () => {
    readinessMock.mockRejectedValue(new Error("Could not load payment account"));
    const { GET } = await import("../route");
    await expect(
      GET(makeReq(), { params: Promise.resolve({ lineItemId: LINE_ITEM_ID }) }),
    ).rejects.toThrow("Could not load payment account");
    expect(rpcCalls.filter((c) => c.fn === "fn_next_invoice_number")).toHaveLength(0);
    expect(capturedUpdates).toHaveLength(0);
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
