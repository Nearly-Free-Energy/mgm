/**
 * POST /api/microgrids & PATCH /api/microgrids/[id] — route tests (#76).
 *
 * Released mutations route through the community-management Cordis
 * capability. Auth/role/plugin checks are mocked; Supabase chains cover
 * parent resolution and persistence.
 *
 * Covers:
 *   - POST: 422 invalid currency (Intl.NumberFormat RangeError)
 *   - POST: 409 duplicate microgrid name in same community (Postgres 23505)
 *   - POST: 403 when the caller has no role for the parent org
 *   - POST: 409 when community management is disabled
 *   - PATCH: dirty-fields — sending {address_city} does NOT clobber name/currency
 *   - PATCH: 422 invalid currency on update
 *   - PATCH: 409 microgrid_currency_locked for a currency change once a
 *     billing period is closed; the same currency again, or a change with
 *     no closed period, goes through
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mocks ─────────────────────────────────────────────────────────────────

const mockRevalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));

let roleRows: unknown[] = [];
let pluginEnabled = true;
let currentUser: { id: string } | null = { id: "user-1" };

const mockInsert = vi.fn();
const mockUpdate = vi.fn();
const mockSingleAfterInsertSelect = vi.fn();
const mockMaybeSingleAfterUpdateSelect = vi.fn();
const mockParentMaybeSingle = vi.fn();
/** The currency read before a currency change: the microgrid's stored currency. */
const mockCurrencyMaybeSingle = vi.fn();
let closedPeriodCount = 0;

const mockFrom = vi.fn((table: string) => {
  if (table === "communities") {
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: () => mockParentMaybeSingle(),
        }),
      }),
    };
  }
  if (table === "microgrids") {
    return {
      insert: (row: unknown) => {
        mockInsert(row);
        return {
          select: () => ({
            single: () => mockSingleAfterInsertSelect(),
          }),
        };
      },
      update: (patch: unknown) => {
        mockUpdate(patch);
        return {
          eq: () => ({
            select: () => ({
              maybeSingle: () => mockMaybeSingleAfterUpdateSelect(),
            }),
          }),
        };
      },
      select: (columns: string) => ({
        eq: () => ({
          maybeSingle: () =>
            columns === "id, currency" ? mockCurrencyMaybeSingle() : mockParentMaybeSingle(),
        }),
      }),
    };
  }
  if (table === "billing_periods") {
    return {
      select: () => ({
        eq: () => ({
          eq: async (column: string, value: string) => {
            expect([column, value]).toEqual(["status", "closed"]);
            return { count: closedPeriodCount, error: null };
          },
        }),
      }),
    };
  }
  throw new Error(`Unexpected table: ${table}`);
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: mockFrom,
    auth: { getUser: async () => ({ data: { user: currentUser } }) },
  }),
}));

vi.mock("@/lib/auth/access", () => ({
  getCurrentUserRoles: async () => roleRows,
  currentUserCanAccessOrg: async () => roleRows.length > 0,
  currentUserCanAccessCommunity: async () => roleRows.length > 0,
  currentUserCanAccessMicrogrid: async () => roleRows.length > 0,
}));

vi.mock("@/lib/plugins/state", () => ({
  isCommunityManagementEnabled: async () => pluginEnabled,
  isPluginEnabledForOrg: async () => pluginEnabled,
}));

const VALID_ORG = "550e8400-e29b-41d4-a716-446655440000";
const VALID_COMMUNITY = "550e8400-e29b-41d4-a716-446655440000";
const VALID_MICROGRID = "550e8400-e29b-41d4-a716-446655440001";

function makePost(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/microgrids", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makePatch(id: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/microgrids/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function seedRole() {
  roleRows = [
    {
      user_id: "user-1",
      role: "org_manager",
      scope_type: "org",
      scope_id: VALID_ORG,
    },
  ];
}

// ── POST tests ──────────────────────────────────────────────────────────

describe("POST /api/microgrids", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentUser = { id: "user-1" };
    seedRole();
    pluginEnabled = true;
    mockSingleAfterInsertSelect.mockReset();
    mockParentMaybeSingle.mockReset().mockResolvedValue({
      data: { org_id: VALID_ORG },
      error: null,
    });
  });

  it("returns 422 with field='currency' when currency is invalid", async () => {
    const { POST } = await import("../route");
    const res = await POST(
      makePost({
        community_id: VALID_COMMUNITY,
        name: "New MG",
        currency: "XXX_NOT_A_CODE",
      })
    );
    expect(res.status).toBe(422);
    expect((await res.clone().json()).code).toBe("microgrid_invalid_currency");
    const json = await res.json();
    expect(json.field).toBe("currency");
  });

  it("returns 422 when currency is missing", async () => {
    const { POST } = await import("../route");
    const res = await POST(
      makePost({
        community_id: VALID_COMMUNITY,
        name: "New MG",
      })
    );
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.field).toBe("currency");
  });

  it("returns 403 when the caller has no role for the parent org", async () => {
    roleRows = [];
    const { POST } = await import("../route");
    const res = await POST(
      makePost({
        community_id: VALID_COMMUNITY,
        name: "New MG",
        currency: "UGX",
      })
    );
    expect(res.status).toBe(403);
  });

  it("refuses a body that is not JSON, and a community_id that is not a UUID, with a code (#317)", async () => {
    const { POST } = await import("../route");
    const notJson = new NextRequest("http://localhost/api/microgrids", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    const res = await POST(notJson);
    expect([res.status, await res.json()]).toEqual([400, { error: "Invalid JSON body", code: "microgrid_invalid_body" }]);

    const malformed = await POST(makePost({ community_id: "not-a-uuid", name: "New MG", currency: "UGX" }));
    expect([malformed.status, await malformed.json()]).toEqual([
      400,
      { error: "Invalid community_id — expected UUID.", code: "microgrid_invalid_community", field: "community_id" },
    ]);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("answers 403 with a code for a community the caller cannot read (#317)", async () => {
    mockParentMaybeSingle.mockReset().mockResolvedValue({ data: null, error: null });
    const { POST } = await import("../route");
    const res = await POST(makePost({ community_id: VALID_COMMUNITY, name: "New MG", currency: "UGX" }));
    expect([res.status, await res.json()]).toEqual([
      403,
      { error: "Not authorized to add microgrids to this community.", code: "community_forbidden" },
    ]);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("returns 409 when community management is disabled", async () => {
    pluginEnabled = false;
    const { POST } = await import("../route");
    const res = await POST(
      makePost({
        community_id: VALID_COMMUNITY,
        name: "New MG",
        currency: "UGX",
      })
    );
    expect(res.status).toBe(409);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("returns 409 with the exact duplicate-name message on Postgres 23505", async () => {
    mockSingleAfterInsertSelect.mockResolvedValueOnce({
      data: null,
      error: {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "microgrids_community_name_unique"',
      },
    });

    const { POST } = await import("../route");
    const res = await POST(
      makePost({
        community_id: VALID_COMMUNITY,
        name: "Kisakye MG-1",
        currency: "UGX",
      })
    );

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe(
      "A microgrid named 'Kisakye MG-1' already exists in this community."
    );
    expect(json.field).toBe("name");
  });

  it("returns 201 with the inserted row on happy path", async () => {
    mockSingleAfterInsertSelect.mockResolvedValueOnce({
      data: { id: "m1", name: "New MG", currency: "USD" },
      error: null,
    });

    const { POST } = await import("../route");
    const res = await POST(
      makePost({
        community_id: VALID_COMMUNITY,
        name: "New MG",
        currency: "USD",
      })
    );

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.microgrid.id).toBe("m1");

    // Verify currency was sent as uppercase ISO code
    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        community_id: VALID_COMMUNITY,
        name: "New MG",
        currency: "USD",
      })
    );

    expect(mockRevalidatePath).toHaveBeenCalledWith("/microgrids", "layout");
    expect(mockRevalidatePath).toHaveBeenCalledWith(
      `/communities/${VALID_COMMUNITY}`,
      "layout"
    );
  });
});

// ── PATCH tests ─────────────────────────────────────────────────────────

describe("PATCH /api/microgrids/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentUser = { id: "user-1" };
    seedRole();
    pluginEnabled = true;
    mockMaybeSingleAfterUpdateSelect.mockReset();
    mockCurrencyMaybeSingle.mockReset();
    closedPeriodCount = 0;
    // Route prefetch and operation resolution share this mock. Calls in
    // order: route parent prefetch, operation microgrid fetch, operation
    // community-org fetch.
    mockParentMaybeSingle.mockReset();
    mockParentMaybeSingle
      .mockResolvedValueOnce({
        data: {
          id: VALID_MICROGRID,
          community_id: VALID_COMMUNITY,
          communities: { org_id: VALID_ORG },
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { id: VALID_MICROGRID, community_id: VALID_COMMUNITY },
        error: null,
      })
      .mockResolvedValue({
        data: { org_id: VALID_ORG },
        error: null,
      });
  });

  it("dirty-fields: sending {address_city} does NOT clobber name/currency", async () => {
    mockMaybeSingleAfterUpdateSelect.mockResolvedValueOnce({
      data: {
        id: "m1",
        name: "Kisakye MG-1",
        currency: "UGX",
        address_city: "Entebbe",
      },
      error: null,
    });

    const { PATCH } = await import("../[id]/route");
    const res = await PATCH(makePatch(VALID_MICROGRID, { address_city: "Entebbe" }), {
      params: Promise.resolve({ id: VALID_MICROGRID }),
    });

    expect(res.status).toBe(200);
    // Supabase update() called with ONLY { address_city: 'Entebbe' } — NOT name, NOT currency
    expect(mockUpdate).toHaveBeenCalledWith({ address_city: "Entebbe" });
  });

  it("returns 422 when PATCH body has invalid currency", async () => {
    const { PATCH } = await import("../[id]/route");
    const res = await PATCH(
      makePatch(VALID_MICROGRID, { currency: "BOGUS" }),
      { params: Promise.resolve({ id: VALID_MICROGRID }) }
    );
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.field).toBe("currency");
  });

  it("returns 409 microgrid_currency_locked for a currency change once a billing period is closed", async () => {
    mockCurrencyMaybeSingle.mockResolvedValueOnce({ data: { id: VALID_MICROGRID, currency: "UGX" }, error: null });
    closedPeriodCount = 2;
    const { PATCH } = await import("../[id]/route");
    const res = await PATCH(makePatch(VALID_MICROGRID, { currency: "USD", address_city: "Entebbe" }), {
      params: Promise.resolve({ id: VALID_MICROGRID }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error:
        "The currency cannot change once a billing period is closed: this microgrid has 2 closed billing periods, and its bills are shown in UGX.",
      code: "microgrid_currency_locked",
      field: "currency",
    });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ["the same currency again, with closed periods", "UGX", 2],
    ["a new currency, with no closed period", "USD", 0],
  ])("goes through for %s", async (_label, currency, closed) => {
    mockCurrencyMaybeSingle.mockResolvedValueOnce({ data: { id: VALID_MICROGRID, currency: "UGX" }, error: null });
    closedPeriodCount = closed;
    mockMaybeSingleAfterUpdateSelect.mockResolvedValueOnce({ data: { id: VALID_MICROGRID, currency }, error: null });
    const { PATCH } = await import("../[id]/route");
    const res = await PATCH(makePatch(VALID_MICROGRID, { currency }), {
      params: Promise.resolve({ id: VALID_MICROGRID }),
    });
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith({ currency });
  });

  it("returns 403 when the caller has no role for the parent org", async () => {
    roleRows = [];
    const { PATCH } = await import("../[id]/route");
    const res = await PATCH(makePatch(VALID_MICROGRID, { name: "X" }), {
      params: Promise.resolve({ id: VALID_MICROGRID }),
    });
    expect(res.status).toBe(403);
  });

  it("refuses an id that is not a UUID, and a microgrid the caller cannot read, with a code (#317)", async () => {
    const { PATCH } = await import("../[id]/route");
    const malformed = await PATCH(makePatch("not-a-uuid", { name: "X" }), {
      params: Promise.resolve({ id: "not-a-uuid" }),
    });
    expect([malformed.status, await malformed.json()]).toEqual([
      400,
      { error: "Invalid microgrid id — expected UUID.", code: "microgrid_invalid_id" },
    ]);

    mockParentMaybeSingle.mockReset().mockResolvedValue({ data: null, error: null });
    const hidden = await PATCH(makePatch(VALID_MICROGRID, { name: "X" }), {
      params: Promise.resolve({ id: VALID_MICROGRID }),
    });
    expect([hidden.status, await hidden.json()]).toEqual([
      403,
      { error: "Not authorized to update this microgrid.", code: "community_forbidden" },
    ]);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("returns 409 on rename collision with 23505 constraint", async () => {
    mockMaybeSingleAfterUpdateSelect.mockResolvedValueOnce({
      data: null,
      error: {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "microgrids_community_name_unique"',
      },
    });

    const { PATCH } = await import("../[id]/route");
    const res = await PATCH(
      makePatch(VALID_MICROGRID, { name: "Kisakye MG-1" }),
      { params: Promise.resolve({ id: VALID_MICROGRID }) }
    );
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe(
      "A microgrid named 'Kisakye MG-1' already exists in this community."
    );
  });
});
